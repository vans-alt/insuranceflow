'use strict';
/**
 * payment-service — premium invoices, payment collection, claim payouts (ledger).
 * DB: PostgreSQL (payment_db) — money needs ACID, row locks and unique idempotency keys.
 * Consumes: policy.created, policy.cancelled, claim.approved
 * Publishes: payment.completed, payout.completed
 *
 * The payment gateway is mocked (MockGateway). Swap for Razorpay/Stripe behind the same interface.
 * The AI agent has NO tool that moves money — payments are UI-only by design.
 */
const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const {
  createService, EventBus, authenticate, authorize, validate, asyncHandler, AppError,
  assertOwnerOrAdmin, retry, ROLES, z,
} = require('@insure/common');

const { app, logger, start } = createService('payment-service');
const bus = new EventBus('payment-service', logger);
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 10 });

async function migrate() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS invoices (
      id            UUID PRIMARY KEY,
      policy_id     VARCHAR(64) NOT NULL UNIQUE,
      policy_number VARCHAR(32) NOT NULL,
      customer_id   VARCHAR(64) NOT NULL,
      amount        NUMERIC(12,2) NOT NULL CHECK (amount > 0),
      status        VARCHAR(16) NOT NULL CHECK (status IN ('PENDING','PAID','CANCELLED')),
      due_date      DATE NOT NULL,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
      paid_at       TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS idx_invoices_customer ON invoices(customer_id);
    CREATE TABLE IF NOT EXISTS transactions (
      id              UUID PRIMARY KEY,
      type            VARCHAR(16) NOT NULL CHECK (type IN ('PREMIUM','PAYOUT')),
      invoice_id      UUID REFERENCES invoices(id),
      claim_id        VARCHAR(64),
      customer_id     VARCHAR(64) NOT NULL,
      amount          NUMERIC(12,2) NOT NULL,
      status          VARCHAR(16) NOT NULL CHECK (status IN ('SUCCESS','FAILED')),
      method          VARCHAR(16),
      provider_ref    VARCHAR(64),
      idempotency_key VARCHAR(128) NOT NULL UNIQUE,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS idx_tx_customer ON transactions(customer_id);
  `);
}

const MockGateway = {
  async charge({ amount, method }) {
    await new Promise((r) => setTimeout(r, 150));
    return { ok: amount > 0, providerRef: `mock_${method.toLowerCase()}_${randomUUID().slice(0, 12)}` };
  },
  async transfer({ amount }) {
    await new Promise((r) => setTimeout(r, 150));
    return { ok: amount > 0, providerRef: `mock_neft_${randomUUID().slice(0, 12)}` };
  },
};

const invDto = (r) => ({ id: r.id, policyId: r.policy_id, policyNumber: r.policy_number, customerId: r.customer_id, amount: Number(r.amount), status: r.status, dueDate: r.due_date, createdAt: r.created_at, paidAt: r.paid_at });
const txDto = (r) => ({ id: r.id, type: r.type, invoiceId: r.invoice_id, claimId: r.claim_id, customerId: r.customer_id, amount: Number(r.amount), status: r.status, method: r.method, providerRef: r.provider_ref, createdAt: r.created_at });

const paySchema = z.object({ method: z.enum(['UPI', 'CARD', 'NETBANKING']) });
const ownerFilter = (req) => (req.user.role === ROLES.ADMIN ? ['', []] : ['WHERE customer_id = $1', [req.user.id]]);

app.use('/payments', authenticate);

app.get('/payments/invoices', asyncHandler(async (req, res) => {
  const [where, params] = ownerFilter(req);
  const { rows } = await pool.query(`SELECT * FROM invoices ${where} ORDER BY created_at DESC LIMIT 100`, params);
  res.json(rows.map(invDto));
}));

app.post('/payments/invoices/:id/pay', authorize(ROLES.CLIENT), validate(paySchema), asyncHandler(async (req, res) => {
  const idemKey = req.headers['idempotency-key'];
  if (!idemKey || idemKey.length < 8) throw new AppError(400, 'Idempotency-Key header is required', 'IDEMPOTENCY_KEY_REQUIRED');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const replay = await client.query('SELECT * FROM transactions WHERE idempotency_key = $1', [`premium:${idemKey}`]);
    if (replay.rows[0]) { await client.query('ROLLBACK'); return res.json(txDto(replay.rows[0])); } // safe retry

    const { rows: [inv] } = await client.query('SELECT * FROM invoices WHERE id = $1 FOR UPDATE', [req.params.id]);
    if (!inv) throw new AppError(404, 'Invoice not found', 'NOT_FOUND');
    assertOwnerOrAdmin(req.user, inv.customer_id);
    if (inv.status !== 'PENDING') throw new AppError(409, `Invoice is ${inv.status}`, 'INVOICE_NOT_PAYABLE');

    const result = await MockGateway.charge({ amount: Number(inv.amount), method: req.body.method });
    const { rows: [tx] } = await client.query(
      `INSERT INTO transactions (id, type, invoice_id, customer_id, amount, status, method, provider_ref, idempotency_key)
       VALUES ($1,'PREMIUM',$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [randomUUID(), inv.id, inv.customer_id, inv.amount, result.ok ? 'SUCCESS' : 'FAILED', req.body.method, result.providerRef, `premium:${idemKey}`],
    );
    if (!result.ok) { await client.query('COMMIT'); throw new AppError(402, 'Payment declined', 'PAYMENT_DECLINED'); }
    await client.query(`UPDATE invoices SET status = 'PAID', paid_at = now() WHERE id = $1`, [inv.id]);
    await client.query('COMMIT');

    bus.publish('payment.completed', {
      purpose: 'PREMIUM', invoiceId: inv.id, policyId: inv.policy_id, policyNumber: inv.policy_number,
      customerId: inv.customer_id, amount: Number(inv.amount), transactionId: tx.id,
    }, { correlationId: req.id });
    return res.status(201).json(txDto(tx));
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}));

app.get('/payments/transactions', asyncHandler(async (req, res) => {
  const [where, params] = ownerFilter(req);
  const { rows } = await pool.query(`SELECT * FROM transactions ${where} ORDER BY created_at DESC LIMIT 100`, params);
  res.json(rows.map(txDto));
}));

async function onEvent(evt) {
  const d = evt.data;
  switch (evt.type) {
    case 'policy.created':
      await pool.query(
        `INSERT INTO invoices (id, policy_id, policy_number, customer_id, amount, status, due_date)
         VALUES ($1,$2,$3,$4,$5,'PENDING', CURRENT_DATE + 15) ON CONFLICT (policy_id) DO NOTHING`,
        [randomUUID(), d.policyId, d.policyNumber, d.customerId, d.premium],
      );
      break;
    case 'policy.cancelled':
      await pool.query(`UPDATE invoices SET status = 'CANCELLED' WHERE policy_id = $1 AND status = 'PENDING'`, [d.policyId]);
      break;
    case 'claim.approved': {
      const transfer = await MockGateway.transfer({ amount: d.approvedAmount });
      const { rows } = await pool.query(
        `INSERT INTO transactions (id, type, claim_id, customer_id, amount, status, method, provider_ref, idempotency_key)
         VALUES ($1,'PAYOUT',$2,$3,$4,$5,'NEFT',$6,$7) ON CONFLICT (idempotency_key) DO NOTHING RETURNING *`,
        [randomUUID(), d.claimId, d.customerId, d.approvedAmount, transfer.ok ? 'SUCCESS' : 'FAILED', transfer.providerRef, `payout:${d.claimId}`],
      );
      if (rows[0]?.status === 'SUCCESS') {
        bus.publish('payout.completed', {
          claimId: d.claimId, claimNumber: d.claimNumber, customerId: d.customerId, amount: d.approvedAmount, transactionId: rows[0].id,
        }, { correlationId: evt.correlationId });
      }
      break;
    }
    default:
  }
}

(async () => {
  await retry(() => pool.query('SELECT 1'), { logger, label: 'postgres' });
  await migrate();
  await bus.connect();
  await bus.subscribe(['policy.created', 'policy.cancelled', 'claim.approved'], onEvent);
  start(Number(process.env.PORT) || 4006);
})().catch((err) => {
  logger.error('fatal startup error', { error: err.message });
  process.exit(1);
});
