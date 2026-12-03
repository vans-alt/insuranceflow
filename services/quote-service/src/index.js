'use strict';
/**
 * quote-service — product catalogue + premium rating + quotes.
 * DB: Redis — quotes are short-lived (TTL 15 days), read-heavy, and need atomic "convert once" locks.
 *   quote:{id}               → JSON quote (EX ttl)
 *   quote:{id}:converted     → policyRef (SET NX — guarantees a quote buys at most one policy)
 *   customer:{id}:quotes     → ZSET of quote ids scored by createdAt
 */
const { randomUUID } = require('node:crypto');
const Redis = require('ioredis');
const {
  createService, authenticate, validate, asyncHandler, AppError, assertOwnerOrAdmin, retry, z,
} = require('@insure/common');
const { PRODUCTS } = require('./products');
const { calculatePremium, TRAVEL_REGION } = require('./premium');

const { app, logger, start } = createService('quote-service');
const redis = new Redis(process.env.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 3 });
const TTL = Number(process.env.QUOTE_TTL_SECONDS) || 15 * 24 * 3600;

const quoteSchema = z.object({
  productCode: z.enum(Object.keys(PRODUCTS)),
  sumInsured: z.number().positive(),
  termMonths: z.number().int().positive(),
  applicant: z.object({
    age: z.number().int().min(0).max(100).optional(),
    smoker: z.boolean().optional(),
    preExistingConditions: z.array(z.string().max(60)).max(10).optional(),
  }).optional(),
  vehicle: z.object({
    make: z.string().max(40).optional(), model: z.string().max(40).optional(),
    year: z.number().int().min(1990).max(2100),
    registrationNumber: z.string().regex(/^[A-Z]{2}[0-9]{1,2}[A-Z]{0,3}[0-9]{4}$/, 'e.g. KA01AB1234'),
    noClaimBonusPercent: z.number().int().optional(),
  }).optional(),
  destination: z.enum(Object.keys(TRAVEL_REGION)).optional(),
});

// ── public catalogue ──
app.get('/products', (_req, res) => res.json(Object.values(PRODUCTS)));
app.get('/products/:code', (req, res, next) => {
  const p = PRODUCTS[req.params.code.toUpperCase()];
  return p ? res.json(p) : next(new AppError(404, 'Unknown product', 'NOT_FOUND'));
});

// ── quotes ──
app.use('/quotes', authenticate);

app.post('/quotes', validate(quoteSchema), asyncHandler(async (req, res) => {
  const product = PRODUCTS[req.body.productCode];
  let premium;
  try {
    premium = calculatePremium(product, req.body);
  } catch (err) {
    throw new AppError(err.status || 422, err.message, err.code || 'RATING_ERROR');
  }
  const now = Date.now();
  const quote = {
    id: randomUUID(),
    customerId: req.user.id,
    productCode: product.code,
    productName: product.name,
    sumInsured: req.body.sumInsured,
    termMonths: req.body.termMonths,
    insured: { applicant: req.body.applicant, vehicle: req.body.vehicle, destination: req.body.destination },
    coverage: product.coverage,
    premium,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + TTL * 1000).toISOString(),
  };
  await redis.multi()
    .set(`quote:${quote.id}`, JSON.stringify(quote), 'EX', TTL)
    .zadd(`customer:${req.user.id}:quotes`, now, quote.id)
    .expire(`customer:${req.user.id}:quotes`, TTL)
    .exec();
  res.status(201).json(quote);
}));

app.get('/quotes', asyncHandler(async (req, res) => {
  const ids = await redis.zrevrange(`customer:${req.user.id}:quotes`, 0, 19);
  if (!ids.length) return res.json([]);
  const raw = await redis.mget(ids.map((id) => `quote:${id}`));
  return res.json(raw.filter(Boolean).map((r) => JSON.parse(r)));
}));

async function loadQuote(id) {
  const raw = await redis.get(`quote:${id}`);
  if (!raw) throw new AppError(404, 'Quote not found or expired', 'QUOTE_NOT_FOUND');
  return JSON.parse(raw);
}

app.get('/quotes/:id', asyncHandler(async (req, res) => {
  const quote = await loadQuote(req.params.id);
  assertOwnerOrAdmin(req.user, quote.customerId);
  const convertedTo = await redis.get(`quote:${quote.id}:converted`);
  res.json({ ...quote, converted: Boolean(convertedTo) });
}));

// Called by policy-service: atomically claim the quote so it can only be bought once.
app.post('/quotes/:id/convert', asyncHandler(async (req, res) => {
  const quote = await loadQuote(req.params.id);
  assertOwnerOrAdmin(req.user, quote.customerId);
  const ok = await redis.set(`quote:${quote.id}:converted`, req.body?.reference || req.id, 'EX', TTL, 'NX');
  if (!ok) throw new AppError(409, 'Quote already converted to a policy', 'QUOTE_CONVERTED');
  res.json({ converted: true });
}));

// Compensation: policy creation failed after we locked the quote.
app.delete('/quotes/:id/convert', asyncHandler(async (req, res) => {
  const quote = await loadQuote(req.params.id);
  assertOwnerOrAdmin(req.user, quote.customerId);
  await redis.del(`quote:${quote.id}:converted`);
  res.status(204).end();
}));

(async () => {
  await retry(() => redis.connect(), { logger, label: 'redis' });
  start(Number(process.env.PORT) || 4004);
})().catch((err) => {
  logger.error('fatal startup error', { error: err.message });
  process.exit(1);
});
