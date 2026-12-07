# InsureFlow — Insurance Microservices Platform with an AI Agent

A working reference insurance platform:

- **Clients** get quotes, buy policies, pay premiums, file and track claims.
- **Admins** review claims with explainable fraud scores, verify KYC, monitor operations.
- **Ira**, an AI agent (**Model + Harness**), helps both through chat, acting only with the user's own permissions and asking before any change.
- **Documents**: policy schedules, claim decision letters and product wordings are generated as PDFs, stored in **Azure Blob Storage**, and indexed so Ira answers from the customer's own documents (RAG).

**11 microservices · 7 database engines + Azure Blob Storage · event-driven · RAG over policy PDFs · Claude or self-hosted gpt-oss-20b (Azure ML) · context- and harness-engineered.**

```
                ┌──────────── React SPA (client portal · admin console · Ira chat) ─────────────┐
                                                │ /api
                                         ┌──────▼──────┐
                                         │ API Gateway │  JWT · rate limit · routing
                                         └──────┬──────┘
   ┌─────────┬─────────┬─────────┬─────────┼─────────┬─────────┬────────────┬─────────┬────────────┬──────────────┐
 auth     customer   quote    policy    claims   payment  notification  fraud     document      agent
 Postgres MongoDB    Redis    MySQL     Cassandra Postgres MongoDB      Neo4j     Postgres+Blob Qdrant+SQLite
   └─────────┴─────────┴──────── RabbitMQ  topic exchange "insurance.events" ─┴─────────┴────────────┴──────────────┘
                        document ─▶ Azure Blob (PDFs) ─▶ document.published ─▶ agent indexes (per-customer RAG)
                        agent ⇄ Claude (Messages API)  or  gpt-oss-20b on an Azure ML endpoint (OpenAI-compatible)
```

## Quick start

```bash
cp .env.example .env          # add ANTHROPIC_API_KEY, or the gpt-oss/Azure ML LLM_* block, to enable the agent
make up                       # docker compose up --build -d   (first boot ~2–3 min: Cassandra is slow to start)
open http://localhost:3000    # register as a client, or log in as admin@insureflow.io / Admin@12345
make smoke                    # end-to-end: register → quote → buy → pay → schedule PDF → claim → fraud → approve → letter PDF → payout
```

Windows (PowerShell, no bash/jq needed):
```powershell
powershell -ExecutionPolicy Bypass -File scripts\smoke-test.ps1
```

Needs Docker with ~6 GB RAM. Local dev of one service: `cd services/x && npm install && node src/index.js` with the env vars from `docker-compose.yml`.

## What's inside

| Folder | |
|---|---|
| `services/` | 10 Node.js services + 1 Python agent service, each with its own `CLAUDE.md` |
| `services/document-service/` | PDF generation (pdfkit) → Azure Blob Storage; `content/wordings/*.md` = product wordings |
| `libs/common` | shared Node kernel: bootstrap, JWT auth, errors, zod validation, RabbitMQ EventBus, http client |
| `frontend/` | React + Vite client & admin portals, Ira chat widget with confirm/cancel action cards |
| `services/agent-service/harness/` | the harness: loop, tools, context, guardrails, memory |
| `services/agent-service/{prompts,knowledge,evals}` | system prompts, RAG corpus, behavioural evals |
| `.claude/` | Claude Code context: skills (frontend, backend, agent-harness, database), subagents, commands, hooks |
| `docs/` | architecture (mermaid), events catalogue, API reference, context & harness engineering, ADRs |
| `infra/` | shared Node Dockerfile, DB init scripts, `infra/azure/` deployment (gpt-oss endpoint, Blob, VM + HTTPS) |
| `scripts/smoke-test.sh` | E2E happy path |

## AI decisions, with people in the loop
| Step | What happens automatically | What a person decides |
|---|---|---|
| **KYC** (upload ID → verify) | document checks (edited file, specimen, checksum, number/name/DOB match, expiry) + history (claims, fraud, industry registry) → clean = verified, forged/expired/someone else's/confirmed fraud = rejected | anything unclear (photos, warnings, mixed history); any decision can be overridden |
| **Application** (underwriting) | low risk (good city, age, cover, clean history) = approved | referred applications: approve or decline |
| **Claim** | AI reads the documents and recommends; small clean claims (≤ ₹25k) can be auto-approved | every rejection; ₹1–5 lakh by one officer; **> ₹5 lakh by two different approvers** |
| **Guardrails** | prompt validation, record-access guard, PII masking, audit trail, LLM validation (`make validate-llm`) | — |

**Also:** coverage check before claiming (with the policy clause), public policy verification at `/verify`, a
validation report on every uploaded document, the KYC rulebook in RAG (rule cited for every KYC finding), and an AI
quote explainer + cover comparison — see [ADR-0007](docs/adr/0007-coverage-verification-document-validation.md).

Try every path with the sample data (genuine and fake documents): `make seed` — see [sample-data/README.md](sample-data/README.md)
and [ADR-0006](docs/adr/0006-kyc-underwriting-approval-tiers.md).

## Deploy to Azure
```bash
source infra/azure/config.env   # set SUFFIX, regions, GPU SKU first
make deploy-llm                 # gpt-oss-20b → Azure ML managed online endpoint
make deploy-azure               # Blob Storage + VM running the whole stack behind HTTPS
```
Details, costs, and troubleshooting: [`docs/deploy-azure.md`](docs/deploy-azure.md).

## Read next
1. [`docs/architecture.md`](docs/architecture.md) — services, databases, flows
2. [`docs/harness-engineering.md`](docs/harness-engineering.md) — how the agent is made safe
3. [`docs/context-engineering.md`](docs/context-engineering.md) — what the model sees, at build time and run time
4. [`docs/events.md`](docs/events.md) · [`docs/api.md`](docs/api.md) · [`docs/adr/`](docs/adr) (ADR-0004: documents, PDF RAG, gpt-oss)

## Tests
```bash
make test        # quote rating, fraud rules, document rendering (node:test) and agent harness + PDF RAG (pytest, fake model)
make evals       # agent behaviour against the real model (Claude key or gpt-oss LLM_* settings)
```

## Working on it with Claude Code
Open the repo in Claude Code. `CLAUDE.md` loads automatically; skills load when relevant
(e.g. any UI task pulls in `.claude/skills/frontend/SKILL.md`). Try:
- `/new-service underwriting-service postgres 4009`
- `/add-agent-tool let clients download their policy schedule`
- `/trace-flow claim payout`
- "use the architecture-reviewer agent on my diff"

Hooks block edits to `.env`/lockfiles and syntax-check + unit-test every edit automatically.

> Demo software: the payment gateway is mocked and policy wordings are illustrative, not real insurance terms.
> Existing local stacks: `make up` creates the new `document_db` automatically (one-shot `document-db-init` container).
