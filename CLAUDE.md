# InsureFlow — project memory for Claude Code

Insurance platform: **11 microservices, 7 database engines + Azure Blob Storage, RabbitMQ events, an AI agent (model + harness, RAG over policy PDFs), React frontend.**
Users: **CLIENT** (customers) and **ADMIN** (claims/KYC operations). The AI agent "Ira" serves both, acting with the user's own JWT.

> This file is loaded into every Claude Code session. Keep it short. Detail lives in the per-service
> `CLAUDE.md` files and in `.claude/skills/*` (loaded only when relevant) — that's progressive disclosure.

## Map
| Path | What | DB | Port |
|---|---|---|---|
| services/api-gateway | edge auth, routing, rate limit | — | 8080 |
| services/auth-service | users, JWT, refresh tokens | PostgreSQL `auth_db` | 4001 |
| services/customer-service | profile, nominees, KYC | MongoDB `customer_db` | 4002 |
| services/policy-service | policy lifecycle state machine | MySQL `policy_db` | 4003 |
| services/quote-service | products + premium rating | Redis | 4004 |
| services/claims-service | FNOL, claim workflow | Cassandra `claims_ks` | 4005 |
| services/payment-service | invoices, payments, payouts | PostgreSQL `payment_db` | 4006 |
| services/notification-service | event → notifications | MongoDB `notification_db` | 4007 |
| services/fraud-service | graph fraud scoring | Neo4j | 4008 |
| services/document-service | policy/claim PDFs → Azure Blob, `document.published` | PostgreSQL `document_db` + Blob | 4009 |
| services/agent-service | AI agent: model + harness + RAG over KB + PDFs (Python) | Qdrant + SQLite | 8000 |
| frontend | React client & admin portals | — | 3000 |
| libs/common | shared Node kernel (auth, errors, events, bootstrap) | — | — |

## Commands
- `make up` / `make down` / `make logs s=<service>` — whole stack via Docker Compose
- `make test` — unit tests (Node pure functions + agent harness with fake model). Run before saying "done".
- `make smoke` — end-to-end happy path against a running stack
- `make evals` — agent behaviour evals against the real model (Claude key, or `LLM_*` for gpt-oss on Azure ML)
- `make deploy-llm` / `make deploy-azure` — Azure: gpt-oss-20b endpoint, then Blob + VM running the stack (`docs/deploy-azure.md`)

## Non-negotiable rules
1. **Database per service.** A service never connects to another service's database. Cross-service data = HTTP via `serviceClient` or events.
2. **Every consumer is idempotent** (RabbitMQ is at-least-once). Use upserts, unique keys, or the event id.
3. **Business rules in services, not in the gateway, frontend or agent prompt.**
4. **Auth in depth:** gateway verifies JWT *and* each service calls `authenticate` + `authorize`/`assertOwnerOrAdmin`.
5. **Money:** only payment-service moves money; every payment carries an Idempotency-Key. The agent has no payment tool — never add one.
6. **New events** must be added to `docs/events.md` first.
7. **Never commit secrets**; config comes from env (`.env.example` documents every variable). `infra/azure/.llm.env` and `.secrets.env` are local-only.
8. **Documents**: only document-service touches Blob Storage. RAG chunks carry `visibility`/`owner_id` and every vector search filters by the caller — never filter after retrieval.
9. **Humans decide the hard calls** (ADR-0005/0006): the AI never rejects a claim; KYC is auto-rejected only on hard
   document evidence or confirmed fraud; underwriting never declines automatically; claims above ₹5 lakh need two
   different approvers; KYC must be VERIFIED to buy a policy and before a claim is approved. Raw ID numbers never leave
   customer-service (use `kycHash`), and KYC documents are never indexed into RAG.

## Code style
- Node: CommonJS, Express 4 via `require('@insure/common').express`, zod for validation, `asyncHandler` on every async route, throw `AppError`.
- Python (agent): typed, pydantic models for every tool's args, no network in unit tests.
- React: function components + hooks, all HTTP through `src/api/client.js`.

## Where to look next
- Architecture & diagrams → `docs/architecture.md`
- Event catalogue → `docs/events.md`
- Agent design → `docs/harness-engineering.md`, `docs/context-engineering.md`
- Documents + RAG + gpt-oss → `docs/adr/0004-documents-in-blob-and-pdf-rag.md`, Azure deployment → `docs/deploy-azure.md`
- Skills: `.claude/skills/frontend`, `backend-service`, `agent-harness`, `database-per-service`
