# claims-service — Cassandra `claims_ks`
Query-first tables: `claims_by_id`, `claims_by_customer`, `claims_by_status`, `claim_events` (see `src/db.js`).
**Every status change goes through `changeStatus()`** — one LOGGED batch across all denormalised tables + a timeline event.
SUBMITTED → UNDER_REVIEW (fraud.scored) → APPROVED | REJECTED (admin) → PAID (payout.completed).
`claim.assessed` (agent) is stored in `ai_*` columns + an `AI_ASSESSED` timeline event; `src/stp.js` may then auto-APPROVE
small clean claims (env `AUTO_APPROVE_*`, 0 = off). **Never auto-reject.** See docs/adr/0005-ai-claim-assessment.md.
Filing validates against policy-service (ACTIVE, owned, incident in period, amount ≤ SI, claim type valid for product).
Clients never see `fraudScore`/`fraudFlags` or the AI recommendation — `clientView()` reduces it to `aiPrecheck` (missing docs + questions).
Endpoints: `POST /claims`, `GET /claims` (client: own; admin: `?status=` or `?customerId=`), `GET /claims/:id`, `POST /claims/:id/decision` (admin).
Consumes: `fraud.scored`, `claim.assessed`, `payout.completed`.
Tests: `node --test tests/*.test.js` (STP policy). Publishes: `claim.filed`, `claim.approved`, `claim.rejected`.
