# policy-service — MySQL `policy_db`
Tables: `policies`, `policy_history` (audit of every transition).
State machine in `TRANSITIONS`; all changes go through `transition()` (transaction + `SELECT … FOR UPDATE` + history row).
PENDING_PAYMENT → ACTIVE (on `payment.completed`) → CANCELLED | EXPIRED.
Purchase saga: GET quote → POST quote convert (lock) → INSERT → on failure DELETE convert (compensate) → publish.
Endpoints: `POST /policies {quoteId}` (client), `GET /policies`, `GET /policies/:id` (id or policy number), `POST /policies/:id/cancel`.
Consumes: `payment.completed`. Publishes: `policy.created`, `policy.activated`, `policy.cancelled`.
