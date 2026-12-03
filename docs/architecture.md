# InsureFlow — Architecture

## 1. System context

```mermaid
flowchart LR
  C([Client / Customer]) -->|browser| FE[React SPA<br/>client portal + admin console]
  A([Admin / Claims ops]) -->|browser| FE
  FE -->|/api/* JWT| GW[API Gateway]
  FE -->|/api/agent/chat| GW
  GW --> AG[agent-service<br/>Model + Harness]
  AG -->|user's JWT, x-actor: ai-agent| GW
  AG <-->|Messages API / OpenAI-compatible| LLM[(Claude · or gpt-oss-20b<br/>on Azure ML endpoint)]
  GW --> SVC[[Domain microservices]]
  SVC <--> MQ{{RabbitMQ<br/>insurance.events}}
  SVC --> BLOB[(Azure Blob Storage<br/>policy PDFs)]
```

## 2. Services and their databases

```mermaid
flowchart TB
  GW[api-gateway :8080]
  subgraph Domain services
    AUTH[auth-service :4001]
    CUST[customer-service :4002]
    POL[policy-service :4003]
    QUO[quote-service :4004]
    CLM[claims-service :4005]
    PAY[payment-service :4006]
    NOT[notification-service :4007]
    FRD[fraud-service :4008]
    DOC[document-service :4009]
    AGT[agent-service :8000]
  end
  AUTH --- PG1[(PostgreSQL<br/>auth_db)]
  PAY --- PG2[(PostgreSQL<br/>payment_db)]
  CUST --- MG1[(MongoDB<br/>customer_db)]
  NOT --- MG2[(MongoDB<br/>notification_db)]
  POL --- MY[(MySQL<br/>policy_db)]
  QUO --- RD[(Redis)]
  CLM --- CS[(Cassandra<br/>claims_ks)]
  FRD --- N4J[(Neo4j)]
  DOC --- PG3[(PostgreSQL<br/>document_db)]
  DOC --- BL[(Azure Blob<br/>PDF files)]
  AGT --- QD[(Qdrant)]
  AGT --- SQ[(SQLite<br/>sessions/audit)]
  GW --> AUTH & CUST & POL & QUO & CLM & PAY & NOT & FRD & DOC & AGT
  POL -. HTTP .-> QUO
  CLM -. HTTP .-> POL
  DOC -. HTTP .-> POL & CUST & CLM
  AGT -. "download PDF (gateway)" .-> DOC
```

| # | Service | Responsibility | Database | Why that engine |
|---|---|---|---|---|
| 1 | api-gateway | edge auth, routing, rate-limit, health | — | stateless |
| 2 | auth-service | identity, JWT, refresh rotation | **PostgreSQL** | ACID + unique constraints for credentials |
| 3 | customer-service | profile, nominees, KYC | **MongoDB** | nested, evolving documents |
| 4 | quote-service | catalogue + premium rating | **Redis** | ephemeral TTL data, atomic SET NX lock |
| 5 | policy-service | policy issuance & lifecycle | **MySQL** | relational state machine with row locks |
| 6 | claims-service | FNOL & claim workflow | **Cassandra** | write-heavy, append-only, highly available |
| 7 | payment-service | invoices, payments, payouts | **PostgreSQL** (separate DB) | money → ACID + idempotency keys |
| 8 | notification-service | event → in-app/email | **MongoDB** (separate DB) | high-volume schemaless log, TTL |
| 9 | fraud-service | explainable graph fraud scoring | **Neo4j** | relationship patterns (fraud rings) |
| 10 | agent-service | AI assistant (model + harness) | **Qdrant** + SQLite | vector search for RAG; private agent memory |
| 11 | document-service | policy schedules, claim letters, wordings as PDFs | **PostgreSQL** (document_db) + **Azure Blob Storage** | registry needs transactions + unique keys; files belong in object storage |

7 distinct database engines: PostgreSQL, MySQL, MongoDB, Redis, Cassandra, Neo4j, Qdrant — plus Azure Blob Storage for files.

## 3. Key flows

### Buy a policy (saga + events)
```mermaid
sequenceDiagram
  autonumber
  participant U as Client
  participant P as policy-service (MySQL)
  participant Q as quote-service (Redis)
  participant MQ as RabbitMQ
  participant $ as payment-service (PG)
  participant N as notification-service
  U->>Q: POST /quotes → premium
  U->>P: POST /policies {quoteId}
  P->>Q: GET /quotes/:id
  P->>Q: POST /quotes/:id/convert (SET NX lock)
  P->>P: INSERT policy PENDING_PAYMENT
  P-->>MQ: policy.created
  MQ-->>$: create invoice
  MQ-->>N: "pay within 15 days"
  U->>$: POST /invoices/:id/pay (Idempotency-Key)
  $-->>MQ: payment.completed
  MQ-->>P: PENDING_PAYMENT → ACTIVE
  P-->>MQ: policy.activated → N
```

### File and settle a claim
```mermaid
sequenceDiagram
  autonumber
  participant U as Client (or Ira on their behalf)
  participant C as claims-service (Cassandra)
  participant P as policy-service
  participant MQ as RabbitMQ
  participant F as fraud-service (Neo4j)
  participant A as Admin
  participant $ as payment-service
  U->>C: POST /claims
  C->>P: GET /policies/:id (ACTIVE? in period? ≤ SI?)
  C->>C: logged batch: 3 tables + timeline
  C-->>MQ: claim.filed
  MQ-->>F: build graph, score rules
  F-->>MQ: fraud.scored
  MQ-->>C: SUBMITTED → UNDER_REVIEW
  A->>C: POST /claims/:id/decision APPROVED
  C-->>MQ: claim.approved
  MQ-->>$: payout (idempotency key payout:{claimId})
  $-->>MQ: payout.completed
  MQ-->>C: APPROVED → PAID
```

### Documents → Blob Storage → RAG
```mermaid
sequenceDiagram
  autonumber
  participant P as policy-service
  participant MQ as RabbitMQ
  participant D as document-service (PG + Blob)
  participant B as Azure Blob Storage
  participant A as agent-service (Qdrant)
  participant N as notification-service
  participant U as Client
  P-->>MQ: policy.activated
  MQ-->>D: render schedule (GET policy, customer via systemToken)
  D->>B: upload customers/{id}/policies/{no}/schedule-v1.pdf
  D-->>MQ: document.published (PRIVATE, ownerId)
  MQ-->>N: "Policy schedule is ready"
  MQ-->>A: index
  A->>D: GET /documents/:id/download (via gateway)
  A->>A: pypdf → "N. Heading" sections → embed → Qdrant {visibility, owner_id}
  U->>A: "who is my nominee?"
  A->>A: search(filter: public OR owner_id = user) → answer with citation
```
Product wordings follow the same path as PUBLIC documents (`content/wordings/*.md` → PDF on boot).
`claim.approved` / `claim.rejected` produce a PRIVATE decision letter. See ADR-0004.

## 4. Cross-cutting decisions
- **Database per service** — see ADR-0001. One PostgreSQL / MongoDB *server* hosts two isolated databases in dev; production uses separate instances.
- **Async by default** — synchronous HTTP is used only where the caller needs an answer now (validate a quote, validate a policy). Everything else is events. See ADR-0002.
- **Auth at the edge and in depth** — gateway verifies JWT; every service re-verifies and checks ownership. See ADR-0003.
- **Delivery semantics** — at-least-once; consumers idempotent; failures go to `<service>.dlq` (no hot retry loops).
- **Observability** — JSON logs with `requestId`/`correlationId` propagated gateway → service → events. Agent responses carry a `trace`.
- **Agent** — never a security boundary; uses the user's own token, has no money-moving tools, needs human confirmation for writes. See `harness-engineering.md`.
- **Documents & RAG** — files live only in document-service's Blob container; the agent indexes them from `document.published` and enforces per-customer visibility inside the vector query. See ADR-0004.
- **Model hosting** — Claude via API, or gpt-oss-20b self-hosted on an Azure ML managed online endpoint (OpenAI-compatible vLLM). Deployment: `deploy-azure.md`.

## 5. Production hardening (next steps)
Kubernetes + Helm charts per service · RS256 JWT with JWKS · Outbox pattern for publish-after-commit ·
OpenTelemetry tracing · Secrets in Vault/KMS · Managed DBs (RDS, Atlas, Keyspaces/Astra, Aura, Qdrant Cloud) ·
Contract tests (Pact) for HTTP + AsyncAPI spec for events · Cassandra RF=3 multi-DC.
