'use strict';
/**
 * customer-service — customer profile, nominees, addresses and KYC.
 * DB: MongoDB (customer_db) — profiles are nested/variable documents (addresses, nominees, KYC docs).
 * Consumes: user.registered, kyc.assessed
 * Publishes: customer.updated, customer.kyc_submitted, customer.kyc_updated
 *
 * KYC:  NOT_SUBMITTED ─submit─▶ PENDING ─kyc.assessed (auto)─▶ VERIFIED | REJECTED
 *                                   └──────── KYC officer ───▶ VERIFIED | REJECTED   (and can override either later)
 */
const { createHash } = require('node:crypto');
const { kycConfig, kycDecision } = require('./kycPolicy');
const { idNumberProblem } = require('./idFormats');
const { MongoClient } = require('mongodb');
const {
  createService, EventBus, authenticate, authorize, validate, asyncHandler,
  AppError, assertOwnerOrAdmin, retry, ROLES, pagination, z,
} = require('@insure/common');

const { app, logger, start } = createService('customer-service');
const bus = new EventBus('customer-service', logger);
const mongo = new MongoClient(process.env.MONGO_URL);
let customers;

const maskDoc = (n) => `${'*'.repeat(Math.max(0, n.length - 4))}${n.slice(-4)}`;
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const toDto = (c) => c && ({ id: c._id, ...Object.fromEntries(Object.entries(c).filter(([k]) => k !== '_id' && k !== 'kycHash')) });
/** Customers see their KYC status and the plain-language reason — not the check details or history signals. */
const clientDto = (c) => {
  const d = toDto(c);
  if (!d) return d;
  delete d.kycHistory;
  if (d.kyc) {
    const { ai, ...kyc } = d.kyc;
    d.kyc = { ...kyc, message: ai?.customerMessage || kyc.note || null };
  }
  return d;
};
const viewFor = (user, c) => (user.role === ROLES.ADMIN ? toDto(c) : clientDto(c));

const profileSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  phone: z.string().regex(/^\+?[0-9]{10,14}$/, 'invalid phone'),
  dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'use YYYY-MM-DD'),
  gender: z.enum(['MALE', 'FEMALE', 'OTHER']),
  address: z.object({
    line1: z.string().max(200), line2: z.string().max(200).optional(),
    city: z.string().max(80), state: z.string().max(80),
    postalCode: z.string().regex(/^[0-9]{6}$/), country: z.string().default('IN'),
  }),
  nominees: z.array(z.object({
    name: z.string().min(2), relation: z.enum(['SPOUSE', 'CHILD', 'PARENT', 'SIBLING', 'OTHER']),
    sharePercent: z.number().int().min(1).max(100),
  })).max(5).refine((n) => n.length === 0 || n.reduce((a, b) => a + b.sharePercent, 0) === 100, 'nominee shares must total 100'),
}).partial();

const kycSchema = z.object({
  documentType: z.enum(['PAN', 'AADHAAR', 'PASSPORT', 'DRIVING_LICENSE']),
  documentNumber: z.string().trim().min(6).max(20).transform((s) => s.replace(/\s+/g, '').toUpperCase()),
  documentId: z.string().uuid().optional(), // file uploaded via POST /documents/kyc
});
const kycDecisionSchema = z.object({ status: z.enum(['VERIFIED', 'REJECTED']), note: z.string().max(300).optional() });
const kycAssessedSchema = z.object({
  customerId: z.string(), documentId: z.string().nullable().optional(), submittedAt: z.string().optional(),
  recommendation: z.enum(['VERIFY', 'REVIEW', 'REJECT']), confidence: z.number().min(0).max(1), hardFail: z.boolean().default(false),
  summary: z.string().max(2000), customerMessage: z.string().max(400).optional(),
  checks: z.array(z.object({ code: z.string(), label: z.string(), status: z.enum(['PASS', 'WARN', 'FAIL', 'SKIP']), detail: z.string().max(400).optional(), rule: z.string().max(120).optional() })).max(30),
  history: z.object({ riskLevel: z.enum(['NONE', 'LOW', 'MEDIUM', 'HIGH']), items: z.array(z.string().max(300)).max(20) }).passthrough(),
  model: z.string().max(100), assessedAt: z.string(),
}).passthrough();
const listQuery = pagination.extend({ q: z.string().max(80).optional(), kycStatus: z.enum(['NOT_SUBMITTED', 'PENDING', 'VERIFIED', 'REJECTED']).optional() });

app.use('/customers', authenticate);

app.get('/customers/me', asyncHandler(async (req, res) => {
  const c = await customers.findOne({ _id: req.user.id });
  if (!c) throw new AppError(404, 'Profile not found', 'NOT_FOUND');
  res.json(viewFor(req.user, c));
}));

app.put('/customers/me', validate(profileSchema), asyncHandler(async (req, res) => {
  const result = await customers.findOneAndUpdate(
    { _id: req.user.id },
    { $set: { ...req.body, updatedAt: new Date() } },
    { returnDocument: 'after' },
  );
  if (!result) throw new AppError(404, 'Profile not found', 'NOT_FOUND');
  bus.publish('customer.updated', { customerId: req.user.id, phone: result.phone, city: result.address?.city }, { correlationId: req.id });
  res.json(viewFor(req.user, result));
}));

app.post('/customers/me/kyc', authorize(ROLES.CLIENT), validate(kycSchema), asyncHandler(async (req, res) => {
  const { documentType, documentNumber, documentId } = req.body;
  const problem = idNumberProblem(documentType, documentNumber);
  if (problem) throw new AppError(422, problem, 'KYC_NUMBER_INVALID');
  const current = await customers.findOne({ _id: req.user.id });
  if (!current) throw new AppError(404, 'Profile not found', 'NOT_FOUND');
  if (current.kyc?.status === 'VERIFIED') throw new AppError(409, 'KYC is already verified', 'KYC_ALREADY_VERIFIED');
  if (current.kyc?.status === 'PENDING') throw new AppError(409, 'Your KYC is being verified — please wait for the result', 'KYC_PENDING');
  if (!current.fullName || !current.dob) throw new AppError(422, 'Add your full name and date of birth to your profile first', 'PROFILE_INCOMPLETE');
  // Never store the raw ID number: masked copy for display + hash for de-duplication and document matching.
  const submittedAt = new Date();
  const kyc = { status: 'PENDING', documentType, documentNumberMasked: maskDoc(documentNumber), documentId: documentId || null, submittedAt };
  const kycHash = createHash('sha256').update(`${documentType}:${documentNumber}`).digest('hex');
  const dup = await customers.findOne({ kycHash, _id: { $ne: req.user.id } });
  if (dup) throw new AppError(409, 'This document is already linked to another customer', 'KYC_DUPLICATE');
  const past = current.kyc && current.kyc.status !== 'NOT_SUBMITTED' ? [{ ...current.kyc, ai: current.kyc.ai ? { recommendation: current.kyc.ai.recommendation, summary: current.kyc.ai.summary } : undefined }] : [];
  await customers.updateOne({ _id: req.user.id }, {
    $set: { kyc, kycHash, updatedAt: new Date() },
    ...(past.length ? { $push: { kycHistory: { $each: past, $slice: -10 } } } : {}),
  });
  bus.publish('customer.kyc_submitted', {
    customerId: req.user.id, documentType, documentId: documentId || null, kycHash,
    attempt: (current.kycHistory?.length || 0) + past.length + 1, submittedAt: submittedAt.toISOString(),
  }, { correlationId: req.id });
  res.status(202).json(kyc);
}));

app.get('/customers', authorize(ROLES.ADMIN), validate(listQuery, 'query'), asyncHandler(async (req, res) => {
  const { q, kycStatus, limit, offset } = req.query;
  const filter = {};
  if (q) filter.$or = [{ fullName: { $regex: escapeRegex(q), $options: 'i' } }, { email: { $regex: escapeRegex(q), $options: 'i' } }];
  if (kycStatus) filter['kyc.status'] = kycStatus;
  const [items, total] = await Promise.all([
    customers.find(filter).sort({ createdAt: -1 }).skip(offset).limit(limit).toArray(),
    customers.countDocuments(filter),
  ]);
  res.json({ items: items.map(toDto), total, limit, offset });
}));

app.get('/customers/:id', asyncHandler(async (req, res) => {
  assertOwnerOrAdmin(req.user, req.params.id);
  const c = await customers.findOne({ _id: req.params.id });
  if (!c) throw new AppError(404, 'Customer not found', 'NOT_FOUND');
  res.json(viewFor(req.user, c));
}));

// KYC officer decision. PENDING → decide; an earlier (automatic or manual) decision can be overridden with a note.
app.patch('/customers/:id/kyc', authorize(ROLES.ADMIN), validate(kycDecisionSchema), asyncHandler(async (req, res) => {
  const c = await customers.findOne({ _id: req.params.id });
  if (!c || !c.kyc || c.kyc.status === 'NOT_SUBMITTED') throw new AppError(409, 'This customer has not submitted KYC', 'KYC_NOT_SUBMITTED');
  const override = c.kyc.status !== 'PENDING';
  if (override && !req.body.note) throw new AppError(422, 'A note is required to override an earlier KYC decision', 'NOTE_REQUIRED');
  if (c.kyc.status === req.body.status) return res.json(toDto(c));
  const result = await customers.findOneAndUpdate(
    { _id: req.params.id, 'kyc.status': c.kyc.status }, // optimistic: nobody decided in the meantime
    {
      $set: { 'kyc.status': req.body.status, 'kyc.note': req.body.note, 'kyc.reviewedAt': new Date(), 'kyc.reviewedBy': req.user.id, 'kyc.automated': false },
      ...(override ? { $push: { kycHistory: { $each: [{ status: c.kyc.status, decidedBy: c.kyc.reviewedBy, at: c.kyc.reviewedAt, overriddenBy: req.user.id, note: req.body.note }], $slice: -10 } } } : {}),
    },
    { returnDocument: 'after' },
  );
  if (!result) throw new AppError(409, 'KYC changed meanwhile — reload and try again', 'KYC_CONFLICT');
  bus.publish('customer.kyc_updated', { customerId: req.params.id, status: req.body.status, note: req.body.note, automated: false, override }, { correlationId: req.id });
  res.json(toDto(result));
}));

// Re-run the AI verification for the current submission (e.g. after the model was down). Keeps the hash internal.
app.post('/customers/:id/kyc/reassess', authorize(ROLES.ADMIN), asyncHandler(async (req, res) => {
  const c = await customers.findOne({ _id: req.params.id });
  if (!c?.kyc || c.kyc.status !== 'PENDING' || !c.kycHash) throw new AppError(409, 'Only a pending KYC can be re-assessed', 'KYC_NOT_PENDING');
  bus.publish('customer.kyc_submitted', {
    customerId: c._id, documentType: c.kyc.documentType, documentId: c.kyc.documentId || null, kycHash: c.kycHash,
    attempt: (c.kycHistory?.length || 0) + 1, submittedAt: new Date(c.kyc.submittedAt).toISOString(), reassess: true,
  }, { correlationId: req.id });
  res.status(202).json({ status: 'REASSESSING' });
}));

/** Store the AI KYC assessment for the submission it was made for, then apply the auto-decision policy. */
async function onKycAssessed(evt) {
  const parsed = kycAssessedSchema.safeParse(evt.data);
  if (!parsed.success) { logger.warn('kyc.assessed rejected: invalid payload', { issues: parsed.error.issues.slice(0, 3) }); return; }
  const a = parsed.data;
  const c = await customers.findOne({ _id: a.customerId });
  if (!c?.kyc || c.kyc.status !== 'PENDING') return; // decided meanwhile
  if ((a.documentId || null) !== (c.kyc.documentId || null)) return; // assessment of an older submission
  const decision = kycDecision(a, kycConfig());
  const set = { 'kyc.ai': { ...a, decision: decision.action, decisionReason: decision.reason }, updatedAt: new Date() };
  if (decision.action !== 'REFER') {
    const status = decision.action === 'VERIFY' ? 'VERIFIED' : 'REJECTED';
    Object.assign(set, {
      'kyc.status': status, 'kyc.note': a.customerMessage || (status === 'VERIFIED' ? 'Verified automatically' : 'We could not verify your document'),
      'kyc.reviewedAt': new Date(), 'kyc.reviewedBy': 'auto:kyc-verifier', 'kyc.automated': true,
    });
  }
  const res = await customers.updateOne({ _id: a.customerId, 'kyc.status': 'PENDING', 'kyc.documentId': c.kyc.documentId ?? null }, { $set: set });
  logger.info('kyc.decision', { customerId: a.customerId, recommendation: a.recommendation, action: decision.action, reason: decision.reason });
  if (res.modifiedCount && decision.action !== 'REFER') {
    bus.publish('customer.kyc_updated', {
      customerId: a.customerId, status: decision.action === 'VERIFY' ? 'VERIFIED' : 'REJECTED', note: set['kyc.note'], automated: true,
    }, { correlationId: evt.correlationId });
  }
}

(async () => {
  await retry(() => mongo.connect(), { logger, label: 'mongodb' });
  customers = mongo.db(process.env.MONGO_DB || 'customer_db').collection('customers');
  await customers.createIndex({ email: 1 }, { unique: true });
  await customers.createIndex({ 'kyc.status': 1 });
  await customers.createIndex({ kycHash: 1 }, { sparse: true });

  await bus.connect();
  // One consumer per service queue: dispatch by type (two subscribe() calls would split messages between handlers).
  await bus.subscribe(['user.registered', 'kyc.assessed'], async (evt) => {
    if (evt.type === 'kyc.assessed') return onKycAssessed(evt);
    const { userId, email, fullName } = evt.data;
    await customers.updateOne( // upsert = idempotent under redelivery
      { _id: userId },
      { $setOnInsert: { email, fullName, kyc: { status: 'NOT_SUBMITTED' }, nominees: [], createdAt: new Date() } },
      { upsert: true },
    );
  });
  start(Number(process.env.PORT) || 4002);
})().catch((err) => {
  logger.error('fatal startup error', { error: err.message });
  process.exit(1);
});
