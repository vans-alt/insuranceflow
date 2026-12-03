# ADR-0004 — Policy documents in Azure Blob Storage, indexed for RAG; gpt-oss-20b as a self-hosted model option

## Status
Accepted

## Context
Customers need downloadable policy schedules and claim letters, and Ira should answer questions from them
("who is my nominee?", "why was my claim rejected?"). Product wordings existed only as markdown inside the agent.
We also want an option to run the model on our own Azure ML endpoint (gpt-oss-20b) instead of a third-party API.

## Decision
1. A new **document-service** owns all generated PDFs: registry in PostgreSQL `document_db`, files in an Azure Blob
   Storage container that no other service reads. It renders from events (`policy.activated`, `policy.cancelled`,
   `claim.approved`, `claim.rejected`) and product wordings (`content/wordings/*.md`, the single source of truth).
2. It publishes **`document.published`**. The agent downloads the PDF **through the gateway** (with a 2-minute system token),
   chunks it on its `N. Heading` lines and stores chunks with `visibility` and `owner_id`.
3. **Access control lives in the retrieval query**, not in the prompt: customers retrieve `public OR owner_id = me`.
4. The LLM adapter supports **Azure ML managed online endpoints** (OpenAI-compatible vLLM): deployment header,
   `reasoning_effort`, and a prompted tool-calling fallback for servers without native tool calling.

## Consequences
+ Files sit in cheap, durable object storage with soft delete and versioning; the DB stays small.
+ Database-per-service holds: the agent never touches the container, document-service never reads other services' DBs.
+ The same PDF the customer downloads is what the agent reads → answers match the official document.
− PDF layout is now a contract between two services (locked by `agent-service/tests/fixtures`).
− Event ordering on first boot can miss events → the agent backfills from `GET /documents` at startup.
− Self-hosting gpt-oss means paying for an always-on GPU; `teardown.sh llm-only` removes it when idle.
