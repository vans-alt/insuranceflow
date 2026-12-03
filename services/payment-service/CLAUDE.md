# payment-service — PostgreSQL `payment_db`
Tables: `invoices` (one per policy, UNIQUE policy_id), `transactions` (PREMIUM | PAYOUT, UNIQUE idempotency_key).
- Paying requires `Idempotency-Key` header; replays return the original transaction.
- Payouts use idempotency key `payout:{claimId}` → an approved claim is paid at most once.
- `MockGateway` stands in for Razorpay/Stripe — keep the same `charge/transfer` interface when replacing.
- The AI agent has no access to payment endpoints that move money. Keep it that way.
Endpoints: `GET /payments/invoices`, `POST /payments/invoices/:id/pay`, `GET /payments/transactions`.
Consumes: `policy.created`, `policy.cancelled`, `claim.approved`. Publishes: `payment.completed`, `payout.completed`.
