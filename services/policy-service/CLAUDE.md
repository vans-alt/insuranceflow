# policy-service — MySQL `policy_db`
Tables: `policies`, `policy_history` (audit of every transition), `policy_underwriting` (decision record, ADR-0006).
State machine in `TRANSITIONS`; all changes go through `transition()` (transaction + `SELECT … FOR UPDATE` + history row).
Apply (KYC must be VERIFIED, `UW_REQUIRE_KYC`) → `src/underwriting.js` scores city tier, age, sum insured, history:
low risk → PENDING_PAYMENT (+ `policy.created` → invoice); otherwise PENDING_UNDERWRITING (+ `policy.referred`) →
underwriter `POST /policies/:id/underwriting` → PENDING_PAYMENT (+ `policy.created`) | DECLINED (+ `policy.declined`).
Never declines automatically. PENDING_PAYMENT → ACTIVE (on `payment.completed`) → CANCELLED | EXPIRED.
Purchase saga: GET quote → underwriting facts (customer + claims with the applicant's token) → POST quote convert (lock)
→ INSERT → on failure DELETE convert (compensate) → publish.
Coverage validation: `src/coverage.js` (pure) behind `POST /policies/:id/coverage-check` — period, claim type, waiting
periods, cover left; each check names the wording `clause`. Indicative only. See ADR-0007.
Endpoints: `POST /policies {quoteId}` (client), `GET /policies`, `GET /policies/:id`, `POST /policies/:id/cancel`,
`POST /policies/:id/underwriting` (admin). Consumes: `payment.completed`.
Publishes: `policy.created`, `policy.referred`, `policy.declined`, `policy.activated`, `policy.cancelled`. Tests: `node --test tests/*.test.js`.
