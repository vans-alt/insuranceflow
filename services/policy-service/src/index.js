'use strict';
/**
 * policy-service — policy issuance and lifecycle (state machine).
 * DB: MySQL (policy_db) — relational, transactional state transitions with row locks + audit history.
 * Consumes: payment.completed
 * Publishes: policy.created, policy.activated, policy.cancelled
 *
 *   PENDING_PAYMENT ──payment.completed──▶ ACTIVE ──(term ends)──▶ EXPIRED
 *          │                                 │
 *          └────────────cancel───────────────┴──▶ CANCELLED
 */
const { randomUUID, randomInt } = require('node:crypto');
const {
  createService, EventBus, authenticate, authorize, validate, asyncHandler, AppError,
  assertOwnerOrAdmin, serviceClient, retry, ROLES, pagination, z,
} = require('@insure/common');
const { pool, migrate } = require('./db');

const { app, logger, start } = createService('policy-service');
const bus = new EventBus('policy-service', logger);
const quoteApi = serviceClient(process.env.QUOTE_URL);

const TRANSITIONS = {
  PENDING_PAYMENT: ['ACTIVE', 'CANCELLED'],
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

  const id = randomUUID();
  // Saga step 1: lock the quote (Redis SET NX). Step 2: insert. Compensate step 1 if step 2 fails.
  await quoteApi(`/quotes/${quote.id}/convert`, { method: 'POST', body: { reference: id }, req });
  const policyNumber = `POL-${quote.productCode}-${new Date().getFullYear()}-${randomInt(100000, 999999)}`;
  try {
    await pool.query(
      `INSERT INTO policies (id, policy_number, customer_id, product_code, quote_id, sum_insured, premium, term_months, status, coverage, insured_details)
       VALUES (?,?,?,?,?,?,?,?, 'PENDING_PAYMENT', ?, ?)`,
      [id, policyNumber, req.user.id, quote.productCode, quote.id, quote.sumInsured, quote.premium.totalPremium,
        quote.termMonths, JSON.stringify(quote.coverage), JSON.stringify(quote.insured)],
    );
    await pool.query('INSERT INTO policy_history (policy_id, to_status, actor, reason) VALUES (?,?,?,?)',
      [id, 'PENDING_PAYMENT', req.user.id, `issued from quote (${req.actor})`]);
  } catch (err) {
    await quoteApi(`/quotes/${quote.id}/convert`, { method: 'DELETE', req }).catch(() => {});
    throw err;
  }
  bus.publish('policy.created', {
    policyId: id, policyNumber, customerId: req.user.id, productCode: quote.productCode,
    premium: quote.premium.totalPremium, sumInsured: quote.sumInsured,
  }, { correlationId: req.id });
  const [[row]] = await pool.query('SELECT * FROM policies WHERE id = ?', [id]);
  res.status(201).json(toDto(row));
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
  res.json({ ...toDto(row), history });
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
