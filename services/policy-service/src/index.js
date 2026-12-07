'use strict';
/**
 * policy-service — policy issuance and lifecycle (state machine).
 * DB: MySQL (policy_db) — relational, transactional state transitions with row locks + audit history.
 * Consumes: payment.completed
 * Publishes: policy.created, policy.referred, policy.declined, policy.activated, policy.cancelled
 *
 *   apply (KYC must be VERIFIED) ─▶ underwriting
 *      low risk ───────────────────────────▶ PENDING_PAYMENT ──payment.completed──▶ ACTIVE ──▶ EXPIRED
 *      otherwise ─▶ PENDING_UNDERWRITING ──underwriter──┬──▶ PENDING_PAYMENT          │
 *                                                       └──▶ DECLINED                  └─cancel─▶ CANCELLED
 *   `policy.created` (→ premium invoice) is published only once the application is approved.
 */
const { randomUUID, randomInt } = require('node:crypto');
const {
  createService, EventBus, authenticate, authorize, validate, asyncHandler, AppError,
  assertOwnerOrAdmin, serviceClient, retry, ROLES, pagination, z,
} = require('@insure/common');
const { pool, migrate } = require('./db');
const { underwrite, underwritingConfig } = require('./underwriting');
const { checkCoverage } = require('./coverage');

const { app, logger, start } = createService('policy-service');
const bus = new EventBus('policy-service', logger);
const quoteApi = serviceClient(process.env.QUOTE_URL);
const customerApi = serviceClient(process.env.CUSTOMER_URL);
const claimsApi = serviceClient(process.env.CLAIMS_URL);

const TRANSITIONS = {
  PENDING_UNDERWRITING: ['PENDING_PAYMENT', 'DECLINED', 'CANCELLED'],
  PENDING_PAYMENT: ['ACTIVE', 'CANCELLED'],
  DECLINED: [],
  ACTIVE: ['CANCELLED', 'EXPIRED'],
  CANCELLED: [],
  EXPIRED: [],
};

const toDto = (r) => r && ({
  id: r.id, policyNumber: r.policy_number, customerId: r.customer_id, productCode: r.product_code,
  quoteId: r.quote_id, sumInsured: Number(r.sum_insured), premium: Number(r.premium), termMonths: r.term_months,
  status: r.status, coverage: r.coverage, insuredDetails: r.insured_details,
  startDate: r.start_date, endDate: r.end_date, createdAt: r.created_at, updatedAt: r.updated_at,
});

async function transition(policyId, to, actor, reason, patch = {}) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [[row]] = await conn.query('SELECT * FROM policies WHERE id = ? FOR UPDATE', [policyId]);
    if (!row) throw new AppError(404, 'Policy not found', 'NOT_FOUND');
    if (row.status === to) { await conn.rollback(); return { policy: row, changed: false }; } // idempotent
    if (!TRANSITIONS[row.status].includes(to)) {
      throw new AppError(409, `Cannot move policy from ${row.status} to ${to}`, 'INVALID_TRANSITION');
    }
    const sets = ['status = ?', ...Object.keys(patch).map((k) => `${k} = ?`)];
    await conn.query(`UPDATE policies SET ${sets.join(', ')} WHERE id = ?`, [to, ...Object.values(patch), policyId]);
    await conn.query('INSERT INTO policy_history (policy_id, from_status, to_status, actor, reason) VALUES (?,?,?,?,?)',
      [policyId, row.status, to, actor, reason || null]);
    await conn.commit();
    return { policy: { ...row, ...patch, status: to }, changed: true };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

const createSchema = z.object({ quoteId: z.string().uuid() });
const uwDecisionSchema = z.object({ decision: z.enum(['APPROVE', 'DECLINE']), note: z.string().trim().min(3).max(400) });
const uwDto = (u) => u && ({
  decision: u.decision, recommendation: u.recommendation, score: u.score, riskLevel: u.risk_level, cityTier: u.city_tier,
  factors: typeof u.factors === 'string' ? JSON.parse(u.factors) : u.factors, summary: u.summary,
  decidedBy: u.decided_by, decidedAt: u.decided_at, note: u.note, createdAt: u.created_at,
});
const policyCreatedEvent = (row) => ({
  policyId: row.id, policyNumber: row.policy_number, customerId: row.customer_id, productCode: row.product_code,
  premium: Number(row.premium), sumInsured: Number(row.sum_insured),
});

/** Facts for underwriting, read with the APPLICANT's own token (each service enforces ownership). */
async function underwritingFacts(req, productCode) {
  const [customer, claims, products, [policies]] = await Promise.all([
    customerApi('/customers/me', { req }),
    claimsApi('/claims?limit=100', { req }).catch(() => []),
    quoteApi('/products').catch(() => []),
    pool.query('SELECT status FROM policies WHERE customer_id = ?', [req.user.id]),
  ]);
  return { customer, claims: Array.isArray(claims) ? claims : [], policies, product: (products || []).find((p) => p.code === productCode) };
}
const cancelSchema = z.object({ reason: z.string().min(3).max(255) });
const listQuery = pagination.extend({
  status: z.enum(Object.keys(TRANSITIONS)).optional(),
  customerId: z.string().optional(),
});

app.use('/policies', authenticate);

app.post('/policies', authorize(ROLES.CLIENT), validate(createSchema), asyncHandler(async (req, res) => {
  const quote = await quoteApi(`/quotes/${req.body.quoteId}`, { req });
  if (quote.customerId !== req.user.id) throw new AppError(403, 'Quote belongs to another customer', 'FORBIDDEN');
  if (new Date(quote.expiresAt) < new Date()) throw new AppError(410, 'Quote expired', 'QUOTE_EXPIRED');

  const facts = await underwritingFacts(req, quote.productCode);
  const cfg = underwritingConfig();
  if (cfg.requireKyc && facts.customer?.kyc?.status !== 'VERIFIED') {
    throw new AppError(409, 'Please complete KYC (Profile & KYC) before buying a policy', 'KYC_REQUIRED');
  }
  const uw = underwrite({ ...facts, sumInsured: Number(quote.sumInsured), config: cfg });
  const status = uw.decision === 'APPROVE' ? 'PENDING_PAYMENT' : 'PENDING_UNDERWRITING';

  const id = randomUUID();
  // Saga step 1: lock the quote (Redis SET NX). Step 2: insert. Compensate step 1 if step 2 fails.
  await quoteApi(`/quotes/${quote.id}/convert`, { method: 'POST', body: { reference: id }, req });
  const policyNumber = `POL-${quote.productCode}-${new Date().getFullYear()}-${randomInt(100000, 999999)}`;
  try {
    await pool.query(
      `INSERT INTO policies (id, policy_number, customer_id, product_code, quote_id, sum_insured, premium, term_months, status, coverage, insured_details)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [id, policyNumber, req.user.id, quote.productCode, quote.id, quote.sumInsured, quote.premium.totalPremium,
        quote.termMonths, status, JSON.stringify(quote.coverage), JSON.stringify(quote.insured)],
    );
    await pool.query('INSERT INTO policy_history (policy_id, to_status, actor, reason) VALUES (?,?,?,?)',
      [id, status, req.user.id, `applied from quote (${req.actor}); underwriting: ${uw.summary}`.slice(0, 255)]);
    await pool.query(
      `INSERT INTO policy_underwriting (policy_id, decision, recommendation, score, risk_level, city_tier, factors, summary, decided_by, decided_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      [id, uw.decision === 'APPROVE' ? 'AUTO_APPROVED' : 'REFERRED', uw.recommendation, uw.score, uw.riskLevel, uw.cityTier,
        JSON.stringify(uw.factors), uw.summary, uw.decision === 'APPROVE' ? 'auto:underwriting' : null, uw.decision === 'APPROVE' ? new Date() : null],
    );
  } catch (err) {
    await quoteApi(`/quotes/${quote.id}/convert`, { method: 'DELETE', req }).catch(() => {});
    throw err;
  }
  const [[row]] = await pool.query('SELECT * FROM policies WHERE id = ?', [id]);
  if (status === 'PENDING_PAYMENT') bus.publish('policy.created', policyCreatedEvent(row), { correlationId: req.id });
  else bus.publish('policy.referred', { policyId: id, policyNumber, customerId: req.user.id, productCode: quote.productCode, score: uw.score }, { correlationId: req.id });
  logger.info('policy.underwritten', { policyId: id, decision: uw.decision, score: uw.score, cityTier: uw.cityTier });
  res.status(201).json({ ...toDto(row), underwriting: clientUw(uw) });
}));

/** Applicants see the outcome, not the points table. */
const clientUw = (u) => ({ decision: u.decision === 'APPROVE' || u.decision === 'AUTO_APPROVED' ? 'APPROVED' : u.decision === 'DECLINED' ? 'DECLINED' : 'IN_REVIEW' });

// Underwriter decision on a referred application (human in the loop).
app.post('/policies/:id/underwriting', authorize(ROLES.ADMIN), validate(uwDecisionSchema), asyncHandler(async (req, res) => {
  const [[u]] = await pool.query('SELECT * FROM policy_underwriting WHERE policy_id = ?', [req.params.id]);
  if (!u) throw new AppError(404, 'No underwriting record for this policy', 'NOT_FOUND');
  const to = req.body.decision === 'APPROVE' ? 'PENDING_PAYMENT' : 'DECLINED';
  const { policy, changed } = await transition(req.params.id, to, req.user.id, `underwriter: ${req.body.note}`.slice(0, 255));
  if (changed) {
    await pool.query('UPDATE policy_underwriting SET decision = ?, decided_by = ?, decided_at = NOW(), note = ? WHERE policy_id = ?',
      [req.body.decision === 'APPROVE' ? 'APPROVED' : 'DECLINED', req.user.id, req.body.note, req.params.id]);
    if (to === 'PENDING_PAYMENT') bus.publish('policy.created', policyCreatedEvent(policy), { correlationId: req.id });
    else bus.publish('policy.declined', { policyId: policy.id, policyNumber: policy.policy_number, customerId: policy.customer_id, note: req.body.note }, { correlationId: req.id });
  }
  res.json(toDto(policy));
}));

app.get('/policies', validate(listQuery, 'query'), asyncHandler(async (req, res) => {
  const { status, customerId, limit, offset } = req.query;
  const where = [];
  const params = [];
  if (req.user.role !== ROLES.ADMIN) { where.push('customer_id = ?'); params.push(req.user.id); }
  else if (customerId) { where.push('customer_id = ?'); params.push(customerId); }
  if (status) { where.push('status = ?'); params.push(status); }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [rows] = await pool.query(`SELECT * FROM policies ${clause} ORDER BY created_at DESC LIMIT ? OFFSET ?`, [...params, limit, offset]);
  const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total FROM policies ${clause}`, params);
  res.json({ items: rows.map(toDto), total, limit, offset });
}));

app.get('/policies/:id', asyncHandler(async (req, res) => {
  const [[row]] = await pool.query('SELECT * FROM policies WHERE id = ? OR policy_number = ?', [req.params.id, req.params.id]);
  if (!row) throw new AppError(404, 'Policy not found', 'NOT_FOUND');
  assertOwnerOrAdmin(req.user, row.customer_id);
  const [history] = await pool.query('SELECT from_status, to_status, actor, reason, created_at FROM policy_history WHERE policy_id = ? ORDER BY id', [row.id]);
  const [[u]] = await pool.query('SELECT * FROM policy_underwriting WHERE policy_id = ?', [row.id]);
  const underwriting = u ? (req.user.role === ROLES.ADMIN ? uwDto(u) : clientUw(u)) : null;
  res.json({ ...toDto(row), history, underwriting });
}));

// Coverage validation: "would this incident be covered?" — indicative, before (or while) claiming.
const coverageSchema = z.object({
  claimType: z.string().max(40),
  incidentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  amount: z.number().positive().max(100_000_000),
  cause: z.enum(['ACCIDENT', 'ILLNESS', 'OTHER']).default('OTHER'),
  condition: z.string().max(300).optional(),
  preExisting: z.boolean().default(false),
});
app.post('/policies/:id/coverage-check', validate(coverageSchema), asyncHandler(async (req, res) => {
  const [[row]] = await pool.query('SELECT * FROM policies WHERE id = ? OR policy_number = ?', [req.params.id, req.params.id]);
  if (!row) throw new AppError(404, 'Policy not found', 'NOT_FOUND');
  assertOwnerOrAdmin(req.user, row.customer_id);
  const path = req.user.role === ROLES.ADMIN ? `/claims?customerId=${encodeURIComponent(row.customer_id)}&limit=100` : '/claims?limit=100';
  const claims = await claimsApi(path, { req }).catch(() => []);
  // The customer's claim list has no policy id / approved amount → read the paid/approved ones in full (few per customer).
  const settled = (Array.isArray(claims) ? claims : []).filter((c) => ['APPROVED', 'PAID'].includes(c.status)).slice(0, 20);
  const details = await Promise.all(settled.map((c) => claimsApi(`/claims/${encodeURIComponent(c.id)}`, { req }).catch(() => null)));
  const priorClaims = details.filter((c) => c && c.policyId === row.id);
  const p = toDto(row);
  const result = checkCoverage({ policy: p, ...req.body, priorClaims });
  res.json({ policyId: p.id, policyNumber: p.policyNumber, productCode: p.productCode, ...result });
}));

app.post('/policies/:id/cancel', validate(cancelSchema), asyncHandler(async (req, res) => {
  const [[row]] = await pool.query('SELECT customer_id FROM policies WHERE id = ?', [req.params.id]);
  if (!row) throw new AppError(404, 'Policy not found', 'NOT_FOUND');
  assertOwnerOrAdmin(req.user, row.customer_id);
  const { policy } = await transition(req.params.id, 'CANCELLED', req.user.id, req.body.reason);
  bus.publish('policy.cancelled', { policyId: policy.id, customerId: policy.customer_id, policyNumber: policy.policy_number, reason: req.body.reason }, { correlationId: req.id });
  res.json(toDto(policy));
}));

async function onPaymentCompleted(evt) {
  const { purpose, policyId } = evt.data;
  if (purpose !== 'PREMIUM') return;
  const [[row]] = await pool.query('SELECT term_months FROM policies WHERE id = ?', [policyId]);
  if (!row) throw new Error(`policy ${policyId} not found`);
  const start = new Date();
  const end = new Date(start);
  end.setMonth(end.getMonth() + row.term_months);
  end.setDate(end.getDate() - 1);
  const iso = (d) => d.toISOString().slice(0, 10);
  const { policy, changed } = await transition(policyId, 'ACTIVE', 'payment-service', `payment ${evt.data.transactionId}`, {
    start_date: iso(start), end_date: iso(end),
  });
  if (changed) {
    bus.publish('policy.activated', {
      policyId, policyNumber: policy.policy_number, customerId: policy.customer_id,
      startDate: iso(start), endDate: iso(end),
    }, { correlationId: evt.correlationId });
  }
}

(async () => {
  await retry(() => pool.query('SELECT 1'), { logger, label: 'mysql' });
  await migrate();
  await bus.connect();
  await bus.subscribe(['payment.completed'], onPaymentCompleted);
  start(Number(process.env.PORT) || 4003);
})().catch((err) => {
  logger.error('fatal startup error', { error: err.message });
  process.exit(1);
});
