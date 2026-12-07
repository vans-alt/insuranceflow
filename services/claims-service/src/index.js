'use strict';
/**
 * claims-service — First Notice of Loss (FNOL), claim workflow, adjudication.
 * DB: Apache Cassandra (claims_ks) — write-heavy, append-only event timeline, high availability
 *     (claims spike after catastrophes: floods, cyclones).
 * Consumes: fraud.scored, claim.assessed, payout.completed
 * Publishes: claim.filed, claim.approved, claim.rejected
 *
 *   SUBMITTED ──fraud.scored──▶ UNDER_REVIEW ──admin──────────────────────▶ APPROVED ──payout.completed──▶ PAID
 *                                    │      └──claim.assessed + STP policy─▶ APPROVED  (small, clean claims only)
 *                                    └──────────admin──▶ REJECTED              (AI never rejects on its own)
 */
const { randomUUID, randomInt } = require('node:crypto');
const {
  createService, EventBus, authenticate, authorize, validate, asyncHandler, AppError,
  assertOwnerOrAdmin, serviceClient, ROLES, z,
} = require('@insure/common');
const { connect, num, cassandra } = require('./db');
const customerApi = serviceClient(process.env.CUSTOMER_URL);
const { stpConfig, straightThroughDecision } = require('./stp');
const { approvalTier, approvalStep } = require('./tiers');

const { app, logger, start } = createService('claims-service');
const bus = new EventBus('claims-service', logger);
const policyApi = serviceClient(process.env.POLICY_URL);
let db;
const P = { prepare: true };

const STATUSES = ['SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'PAID'];
const CLAIM_TYPES = {
  HEALTH: ['HOSPITALISATION', 'DAY_CARE', 'OTHER'],
  MOTOR: ['ACCIDENT', 'THEFT', 'NATURAL_CALAMITY', 'THIRD_PARTY', 'OTHER'],
  LIFE: ['DEATH', 'TERMINAL_ILLNESS'],
  TRAVEL: ['MEDICAL_EMERGENCY', 'TRIP_DELAY', 'BAGGAGE_LOSS', 'OTHER'],
};

const toDto = (r) => r && ({
  id: r.claim_id, claimNumber: r.claim_number, customerId: r.customer_id, policyId: r.policy_id,
  policyNumber: r.policy_number, claimType: r.claim_type, amount: num(r.amount), approvedAmount: num(r.approved_amount),
  incidentDate: r.incident_date, description: r.description, status: r.status, fraudScore: r.fraud_score,
  fraudFlags: r.fraud_flags || [], decisionNote: r.decision_note, createdAt: r.created_at, updatedAt: r.updated_at,
  approvalTier: approvalTier(num(r.amount)).tier,
  firstApproval: r.first_approved_by ? {
    by: r.first_approved_by, at: r.first_approved_at, amount: num(r.first_approved_amount), note: r.first_approval_note,
  } : null,
  aiAssessment: r.ai_assessed_at ? {
    recommendation: r.ai_recommendation, confidence: r.ai_confidence, suggestedAmount: num(r.ai_suggested_amount),
    summary: r.ai_summary, missingDocuments: r.ai_missing_documents || [], questionsForCustomer: r.ai_questions || [],
    assessedAt: r.ai_assessed_at, ...safeJson(r.ai_assessment),
  } : null,
});

function safeJson(s) {
  try {
    const { factors, inputs, model } = JSON.parse(s || '{}');
    return { factors: factors || [], inputs: inputs || {}, model: model || null };
  } catch {
    return {};
  }
}

/** Claimants see the document check only — never the recommendation, confidence or fraud signals. */
function clientView(dto) {
  const a = dto.aiAssessment;
  delete dto.fraudScore;
  delete dto.fraudFlags;
  dto.aiPrecheck = a ? {
    status: a.missingDocuments.length ? 'DOCUMENTS_NEEDED' : 'DOCUMENTS_COMPLETE',
    missingDocuments: a.missingDocuments, questionsForCustomer: a.questionsForCustomer, checkedAt: a.assessedAt,
  } : null;
  delete dto.aiAssessment;
  return dto;
}

async function getClaim(id) {
  const rs = await db.execute('SELECT * FROM claims_by_id WHERE claim_id = ?', [id], P);
  const row = rs.first();
  if (!row) throw new AppError(404, 'Claim not found', 'NOT_FOUND');
  return row;
}

function addEvent(claimId, type, actor, detail) {
  return { query: 'INSERT INTO claim_events (claim_id, event_time, event_type, actor, detail) VALUES (?, now(), ?, ?, ?)', params: [claimId, type, actor, detail || null] };
}

/** Status lives in 3 denormalised tables → update them together in a LOGGED batch (atomic across partitions). */
async function changeStatus(row, to, actor, extra = {}) {
  if (row.status === to) return false; // idempotent
  const now = new Date();
  const q = [
    { query: 'DELETE FROM claims_by_status WHERE status = ? AND created_at = ? AND claim_id = ?', params: [row.status, row.created_at, row.claim_id] },
    {
      query: `INSERT INTO claims_by_status (status, created_at, claim_id, claim_number, customer_id, claim_type, amount, fraud_score) VALUES (?,?,?,?,?,?,?,?)`,
      params: [to, row.created_at, row.claim_id, row.claim_number, row.customer_id, row.claim_type, row.amount, extra.fraud_score ?? row.fraud_score],
    },
    { query: 'UPDATE claims_by_customer SET status = ? WHERE customer_id = ? AND created_at = ? AND claim_id = ?', params: [to, row.customer_id, row.created_at, row.claim_id] },
  ];
  const sets = ['status = ?', 'updated_at = ?', ...Object.keys(extra).map((k) => `${k} = ?`)];
  q.push({ query: `UPDATE claims_by_id SET ${sets.join(', ')} WHERE claim_id = ?`, params: [to, now, ...Object.values(extra), row.claim_id] });
  q.push(addEvent(row.claim_id, `STATUS_${to}`, actor, extra.decision_note));
  await db.batch(q, { prepare: true, logged: true });
  return true;
}

const fileSchema = z.object({
  policyId: z.string().min(1),
  claimType: z.string(),
  amount: z.number().positive().max(100_000_000),
  incidentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  description: z.string().trim().min(20).max(2000),
});
const decisionSchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED']),
  approvedAmount: z.number().positive().optional(),
  note: z.string().trim().min(5).max(500),
});
const listQuery = z.object({
  status: z.enum(STATUSES).optional(),
  customerId: z.string().max(64).optional(), // ADMIN: one customer's claim history
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

app.use('/claims', authenticate);

app.post('/claims', authorize(ROLES.CLIENT), validate(fileSchema), asyncHandler(async (req, res) => {
  const b = req.body;
  // Cross-service validation via policy-service (with the caller's own token → ownership enforced there too)
  const policy = await policyApi(`/policies/${b.policyId}`, { req });
  if (policy.customerId !== req.user.id) throw new AppError(403, 'Not your policy', 'FORBIDDEN');
  if (policy.status !== 'ACTIVE') throw new AppError(422, `Policy is ${policy.status}; only ACTIVE policies can be claimed`, 'POLICY_NOT_ACTIVE');
  if (!CLAIM_TYPES[policy.productCode]?.includes(b.claimType)) {
    throw new AppError(422, `claimType for ${policy.productCode} must be one of ${CLAIM_TYPES[policy.productCode].join(', ')}`, 'INVALID_CLAIM_TYPE');
  }
  const day = (d) => String(d).slice(0, 10);
  if (b.incidentDate > new Date().toISOString().slice(0, 10)) throw new AppError(422, 'Incident date cannot be in the future', 'INVALID_DATE');
  if (b.incidentDate < day(policy.startDate) || b.incidentDate > day(policy.endDate)) {
    throw new AppError(422, 'Incident date is outside the policy period', 'OUTSIDE_COVER');
  }
  if (b.amount > policy.sumInsured) throw new AppError(422, 'Claim amount exceeds sum insured', 'EXCEEDS_SUM_INSURED');

  const id = randomUUID();
  const claimNumber = `CLM-${new Date().getFullYear()}-${randomInt(1_000_000, 9_999_999)}`;
  const now = new Date();
  const amount = cassandra.types.BigDecimal.fromString(String(b.amount));
  await db.batch([
    {
      query: `INSERT INTO claims_by_id (claim_id, claim_number, customer_id, policy_id, policy_number, claim_type, amount, incident_date, description, status, fraud_flags, created_at, updated_at)
              VALUES (?,?,?,?,?,?,?,?,?, 'SUBMITTED', [], ?, ?)`,
      params: [id, claimNumber, req.user.id, policy.id, policy.policyNumber, b.claimType, amount, b.incidentDate, b.description, now, now],
    },
    {
      query: `INSERT INTO claims_by_customer (customer_id, created_at, claim_id, claim_number, claim_type, status, amount) VALUES (?,?,?,?,?, 'SUBMITTED', ?)`,
      params: [req.user.id, now, id, claimNumber, b.claimType, amount],
    },
    {
      query: `INSERT INTO claims_by_status (status, created_at, claim_id, claim_number, customer_id, claim_type, amount) VALUES ('SUBMITTED', ?,?,?,?,?,?)`,
      params: [now, id, claimNumber, req.user.id, b.claimType, amount],
    },
    addEvent(id, 'FILED', req.actor === 'ai-agent' ? `${req.user.id} via ai-agent` : req.user.id, `amount ${b.amount}`),
  ], { prepare: true, logged: true });

  bus.publish('claim.filed', {
    claimId: id, claimNumber, customerId: req.user.id, policyId: policy.id, policyNumber: policy.policyNumber,
    productCode: policy.productCode, claimType: b.claimType, amount: b.amount, sumInsured: policy.sumInsured,
    policyStartDate: day(policy.startDate), incidentDate: b.incidentDate, filedAt: now.toISOString(),
  }, { correlationId: req.id });
  res.status(201).json(toDto(await getClaim(id)));
}));

app.get('/claims', validate(listQuery, 'query'), asyncHandler(async (req, res) => {
  const { status, customerId, limit } = req.query;
  let rs;
  if (req.user.role === ROLES.ADMIN && customerId) {
    rs = await db.execute('SELECT * FROM claims_by_customer WHERE customer_id = ? LIMIT ?', [customerId, limit], P);
  } else if (req.user.role === ROLES.ADMIN) {
    rs = await db.execute('SELECT * FROM claims_by_status WHERE status = ? LIMIT ?', [status || 'UNDER_REVIEW', limit], P);
  } else {
    rs = await db.execute('SELECT * FROM claims_by_customer WHERE customer_id = ? LIMIT ?', [req.user.id, limit], P);
  }
  res.json(rs.rows.map((r) => ({
    id: r.claim_id, claimNumber: r.claim_number, customerId: r.customer_id, claimType: r.claim_type,
    status: r.status, amount: num(r.amount), fraudScore: r.fraud_score ?? null, createdAt: r.created_at,
  })));
}));

app.get('/claims/:id', asyncHandler(async (req, res) => {
  const row = await getClaim(req.params.id);
  assertOwnerOrAdmin(req.user, row.customer_id);
  const ev = await db.execute('SELECT event_time, event_type, actor, detail FROM claim_events WHERE claim_id = ?', [row.claim_id], P);
  const timeline = ev.rows.map((e) => ({ at: e.event_time.getDate(), type: e.event_type, actor: e.actor, detail: e.detail }));
  const dto = toDto(row);
  if (req.user.role === ROLES.ADMIN) return res.json({ ...dto, timeline });
  res.json({ ...clientView(dto), timeline: timeline.map(clientEvent) }); // never leak fraud/AI signals to claimants
}));

/** Timeline as the claimant sees it: internal actors and AI/fraud details are replaced with plain wording. */
function clientEvent(e) {
  if (e.type === 'AI_ASSESSED') {
    const missing = /missing: (.*)$/.exec(e.detail || '')?.[1];
    return { at: e.at, type: 'DOCUMENTS_CHECKED', actor: 'InsureFlow', detail: missing ? `Still needed: ${missing}` : 'Documents received and checked' };
  }
  if (e.type === 'FIRST_APPROVAL') return { at: e.at, type: 'SENIOR_REVIEW', actor: 'Claims team', detail: 'Your claim is with a senior claims manager for final approval' };
  if (e.type === 'STATUS_UNDER_REVIEW') return { at: e.at, type: e.type, actor: 'InsureFlow', detail: null };
  if (e.type === 'STATUS_APPROVED' || e.type === 'STATUS_REJECTED') return { at: e.at, type: e.type, actor: 'Claims team', detail: e.detail };
  if (e.type === 'FILED') return { at: e.at, type: e.type, actor: 'You', detail: null };
  return { at: e.at, type: e.type, actor: 'InsureFlow', detail: e.type === 'STATUS_PAID' ? e.detail : null };
}


app.post('/claims/:id/decision', authorize(ROLES.ADMIN), validate(decisionSchema), asyncHandler(async (req, res) => {
  const row = await getClaim(req.params.id);
  if (!['SUBMITTED', 'UNDER_REVIEW'].includes(row.status)) throw new AppError(409, `Claim already ${row.status}`, 'ALREADY_DECIDED');
  const { decision, note } = req.body;
  const approvedAmount = decision === 'APPROVED' ? (req.body.approvedAmount ?? num(row.amount)) : null;
  if (approvedAmount != null && approvedAmount > num(row.amount)) throw new AppError(422, 'approvedAmount exceeds claimed amount', 'INVALID_AMOUNT');

  const actor = req.actor === 'ai-agent' ? `${req.user.id} via ai-agent` : req.user.id;
  if (decision === 'APPROVED') {
    // KYC gate: no claim is approved for an unverified customer.
    const customer = await customerApi(`/customers/${encodeURIComponent(row.customer_id)}`, { req }).catch(() => null);
    if (customer?.kyc?.status !== 'VERIFIED') {
      throw new AppError(409, `Customer KYC is ${customer?.kyc?.status || 'unknown'} — verify KYC before approving`, 'KYC_NOT_VERIFIED');
    }
    const step = approvalStep({ amount: num(row.amount), approverId: req.user.id, first: row.first_approved_by ? { by: row.first_approved_by } : null });
    if (step.action === 'DENY') throw new AppError(409, step.reason, 'SECOND_APPROVER_REQUIRED');
    if (step.action === 'FIRST') {
      await db.batch([
        { query: 'UPDATE claims_by_id SET first_approved_by = ?, first_approved_at = ?, first_approved_amount = ?, first_approval_note = ?, updated_at = ? WHERE claim_id = ?',
          params: [req.user.id, new Date(), cassandra.types.BigDecimal.fromString(String(approvedAmount)), note, new Date(), row.claim_id] },
        addEvent(row.claim_id, 'FIRST_APPROVAL', actor, `₹${approvedAmount} — ${note}`),
      ], { prepare: true, logged: true });
      return res.status(202).json({ ...toDto(await getClaim(row.claim_id)), awaitingSecondApproval: true, message: step.reason });
    }
  }
  await changeStatus(row, decision, actor, {
    decision_note: note,
    approved_amount: approvedAmount != null ? cassandra.types.BigDecimal.fromString(String(approvedAmount)) : null,
  });
  const payload = { claimId: row.claim_id, claimNumber: row.claim_number, customerId: row.customer_id, policyId: row.policy_id, note };
  if (decision === 'APPROVED') bus.publish('claim.approved', { ...payload, approvedAmount }, { correlationId: req.id });
  else bus.publish('claim.rejected', payload, { correlationId: req.id });
  res.json(toDto(await getClaim(row.claim_id)));
}));

async function onEvent(evt) {
  const { claimId } = evt.data;
  const row = await getClaim(claimId);
  if (evt.type === 'fraud.scored') {
    if (row.status !== 'SUBMITTED') return;
    await changeStatus(row, 'UNDER_REVIEW', 'fraud-service', {
      fraud_score: evt.data.score,
      fraud_flags: evt.data.flags,
      decision_note: null,
    });
  } else if (evt.type === 'payout.completed') {
    await changeStatus(row, 'PAID', 'payment-service', { decision_note: row.decision_note });
  } else if (evt.type === 'claim.assessed') {
    await onAssessed(row, evt);
  }
}

/** Store the AI recommendation (idempotent: same inputHash → no-op), then apply the straight-through policy. */
async function onAssessed(row, evt) {
  const a = evt.data;
  if (!['SUBMITTED', 'UNDER_REVIEW'].includes(row.status)) return; // decided meanwhile
  const prev = safeJsonRaw(row.ai_assessment);
  if (prev.inputHash && prev.inputHash === a.inputHash && prev.assessedAt === a.assessedAt) return;
  const details = JSON.stringify({ factors: a.factors, inputs: a.inputs, model: a.model, inputHash: a.inputHash, assessedAt: a.assessedAt });
  await db.batch([
    {
      query: `UPDATE claims_by_id SET ai_recommendation = ?, ai_confidence = ?, ai_suggested_amount = ?, ai_summary = ?, ai_assessment = ?,
              ai_missing_documents = ?, ai_questions = ?, ai_assessed_at = ?, updated_at = ? WHERE claim_id = ?`,
      params: [a.recommendation, a.confidence, a.suggestedAmount != null ? cassandra.types.BigDecimal.fromString(String(a.suggestedAmount)) : null,
        a.summary, details, a.missingDocuments || [], a.questionsForCustomer || [], new Date(a.assessedAt), new Date(), row.claim_id],
    },
    addEvent(row.claim_id, 'AI_ASSESSED', `ai-assessor (${a.model})`, `${a.recommendation} · confidence ${a.confidence}${a.missingDocuments?.length ? ` · missing: ${a.missingDocuments.join('; ')}` : ''}`),
  ], { prepare: true, logged: true });

  const decision = straightThroughDecision({
    claim: { status: row.status, amount: num(row.amount), fraudScore: row.fraud_score },
    assessment: a, config: stpConfig(),
  });
  logger.info('claim.stp', { claimId: row.claim_id, approve: decision.approve, reason: decision.reason });
  if (!decision.approve) return;
  const fresh = await getClaim(row.claim_id);
  const note = `Approved automatically: documents complete and verified, low risk. Approved amount ₹${decision.amount}.`;
  const changed = await changeStatus(fresh, 'APPROVED', 'auto:ai-straight-through', {
    decision_note: note, approved_amount: cassandra.types.BigDecimal.fromString(String(decision.amount)),
  });
  if (changed) {
    bus.publish('claim.approved', {
      claimId: fresh.claim_id, claimNumber: fresh.claim_number, customerId: fresh.customer_id, policyId: fresh.policy_id,
      note, approvedAmount: decision.amount, automated: true,
    }, { correlationId: evt.correlationId });
  }
}

function safeJsonRaw(s) {
  try {
    return JSON.parse(s || '{}');
  } catch {
    return {};
  }
}

(async () => {
  db = await connect(logger);
  await bus.connect();
  await bus.subscribe(['fraud.scored', 'claim.assessed', 'payout.completed'], onEvent);
  start(Number(process.env.PORT) || 4005);
})().catch((err) => {
  logger.error('fatal startup error', { error: err.message });
  process.exit(1);
});
