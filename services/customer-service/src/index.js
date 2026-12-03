'use strict';
/**
 * customer-service — customer profile, nominees, addresses and KYC.
 * DB: MongoDB (customer_db) — profiles are nested/variable documents (addresses, nominees, KYC docs).
 * Consumes: user.registered
 * Publishes: customer.updated, customer.kyc_updated
 */
const { createHash } = require('node:crypto');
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
  documentNumber: z.string().trim().min(6).max(20),
});
const kycDecisionSchema = z.object({ status: z.enum(['VERIFIED', 'REJECTED']), note: z.string().max(300).optional() });
const listQuery = pagination.extend({ q: z.string().max(80).optional(), kycStatus: z.enum(['NOT_SUBMITTED', 'PENDING', 'VERIFIED', 'REJECTED']).optional() });

app.use('/customers', authenticate);

app.get('/customers/me', asyncHandler(async (req, res) => {
  const c = await customers.findOne({ _id: req.user.id });
  if (!c) throw new AppError(404, 'Profile not found', 'NOT_FOUND');
  res.json(toDto(c));
}));

app.put('/customers/me', validate(profileSchema), asyncHandler(async (req, res) => {
  const result = await customers.findOneAndUpdate(
    { _id: req.user.id },
    { $set: { ...req.body, updatedAt: new Date() } },
    { returnDocument: 'after' },
  );
  if (!result) throw new AppError(404, 'Profile not found', 'NOT_FOUND');
  bus.publish('customer.updated', { customerId: req.user.id, phone: result.phone, city: result.address?.city }, { correlationId: req.id });
  res.json(toDto(result));
}));

app.post('/customers/me/kyc', validate(kycSchema), asyncHandler(async (req, res) => {
  const { documentType, documentNumber } = req.body;
  // Never store the raw ID number: masked copy for display + hash for de-duplication.
  const kyc = { status: 'PENDING', documentType, documentNumberMasked: maskDoc(documentNumber), submittedAt: new Date() };
  const kycHash = createHash('sha256').update(`${documentType}:${documentNumber.toUpperCase()}`).digest('hex');
  const dup = await customers.findOne({ kycHash, _id: { $ne: req.user.id } });
  if (dup) throw new AppError(409, 'This document is already linked to another customer', 'KYC_DUPLICATE');
  await customers.updateOne({ _id: req.user.id }, { $set: { kyc, kycHash, updatedAt: new Date() } });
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
  res.json(toDto(c));
}));

app.patch('/customers/:id/kyc', authorize(ROLES.ADMIN), validate(kycDecisionSchema), asyncHandler(async (req, res) => {
  const result = await customers.findOneAndUpdate(
    { _id: req.params.id, 'kyc.status': 'PENDING' },
    { $set: { 'kyc.status': req.body.status, 'kyc.note': req.body.note, 'kyc.reviewedAt': new Date(), 'kyc.reviewedBy': req.user.id } },
    { returnDocument: 'after' },
  );
  if (!result) throw new AppError(409, 'No pending KYC for this customer', 'KYC_NOT_PENDING');
  bus.publish('customer.kyc_updated', { customerId: req.params.id, status: req.body.status, note: req.body.note }, { correlationId: req.id });
  res.json(toDto(result));
}));

(async () => {
  await retry(() => mongo.connect(), { logger, label: 'mongodb' });
  customers = mongo.db(process.env.MONGO_DB || 'customer_db').collection('customers');
  await customers.createIndex({ email: 1 }, { unique: true });
  await customers.createIndex({ 'kyc.status': 1 });
  await customers.createIndex({ kycHash: 1 }, { sparse: true });

  await bus.connect();
  await bus.subscribe(['user.registered'], async (evt) => {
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
