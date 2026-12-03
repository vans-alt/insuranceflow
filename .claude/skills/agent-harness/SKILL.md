---
name: agent-harness
description: Change the Ira AI agent — tools, prompts, guardrails, memory, RAG knowledge, or the agent loop in services/agent-service. Use when adding an agent capability, editing prompts/knowledge, or debugging agent behaviour.
---

# Agent harness skill  (Agent = Model + Harness)

The model only reasons. The harness decides **what it sees** (context), **what it can do** (tools),
**what it must not do** (guardrails), **what it remembers** (memory) and **how it runs** (loop).

## Files
| File | Responsibility |
|---|---|
| `harness/loop.py` | agent loop, step/tool budgets, WRITE → pending action, confirm/reject, compaction, trace |
| `harness/tools.py` | tool registry: name, description, pydantic args, roles, risk, handler |
| `harness/context.py` | layered system prompt + RAG + char budget trimming |
| `harness/guardrails.py` | injection block, PII redaction, tool permission, output filter |
| `harness/memory.py` | SQLite: sessions, messages, summaries, pending_actions, audit |
| `prompts/*.md` | identity + per-role operating procedures |
| `knowledge/*.md` | public RAG corpus (FAQ, claims process), chunked on `## ` headings — each section must stand alone |
| `rag/documents.py`, `rag/pdf.py`, `app/events.py` | document-service PDFs → chunks with `visibility`/`owner_id` (consumes `document.published`) |
| `rag/store.py` | vector store; **access filter is applied inside the query** — never filter results afterwards |
| `harness/llm.py` | model adapters; OpenAI-compatible client with Azure ML headers, reasoning effort, native/prompted tool modes |
| `evals/cases.yaml` | behavioural evals against the real model |

## Recipe: add a tool
1. Make sure the microservice endpoint exists and enforces auth itself (the agent is never the security boundary).
2. In `tools.py`: pydantic args model (descriptions matter — the model reads them), then a `Tool(...)` entry:
   - `roles`: the narrowest set. Admin tools must be `frozenset({ADMIN})`.
   - `risk`: `Risk.WRITE` for anything that changes state → automatic human confirmation. Give it a `confirm_template`.
   - handler calls `gw.call(p, METHOD, "/path")` — always through the gateway with the user's token.
3. Mention when to use it in `prompts/role_<role>.md` (procedures, not tool docs).
4. Add a unit test in `tests/test_harness.py` with `FakeModel` (role visibility + WRITE gating).
5. Add an eval case in `evals/cases.yaml`. Run `make test-agent` then `make evals`.

## Recipe: add RAG content
- Public product wording → edit/add `services/document-service/content/wordings/<PRODUCT>.md` (it becomes a PDF and is
  indexed automatically). FAQs/procedures → `knowledge/*.md`.
- New private document type → render it in document-service with `N. Heading` section lines, publish `document.published`
  with `visibility: PRIVATE` and `ownerId`. The indexer refuses private documents without an owner.

## Never
- Never add tools that move money, change bank details, or act on another user's data.
- Never put live user data into the system prompt — fetch it just-in-time via tools.
- Never concatenate tool output into the system prompt; it goes back as `tool_result` (untrusted data).
- Never execute a WRITE tool without a `pending_actions` confirmation round-trip.
- Never weaken `guardrails.py` without a test proving the new behaviour.
- Never search the vector store without the caller's `owner_id` filter, and never use the system token for chat tools.

## Debugging
Every `/agent/chat` response includes `trace` (context layers, trimmed chunks, each LLM step's stop_reason,
each tool's outcome + latency) and `usage`. The `audit` table in SQLite records every tool call with redacted args.
