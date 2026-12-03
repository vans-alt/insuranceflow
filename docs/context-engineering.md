# Context engineering

Context engineering = deciding **what information is in the model's window, in what form, at what moment**.
InsureFlow applies it at two levels:

1. **Build time** — the context Claude Code gets while *developing* this repo (`CLAUDE.md`, `.claude/`).
2. **Run time** — the context the Ira agent gets while *serving users* (`services/agent-service/harness/context.py`).

---

## 1. Build-time context (Claude Code)

| Layer | File(s) | Loaded | Purpose |
|---|---|---|---|
| Project memory | `/CLAUDE.md` | every session | map, commands, non-negotiable rules. Kept < 100 lines. |
| Nested memory | `services/*/CLAUDE.md`, `frontend/CLAUDE.md` | when working in that folder | service contract: DB, endpoints, events, invariants |
| Skills | `.claude/skills/<name>/SKILL.md` | on demand, when the task matches the `description` | deep procedures: frontend, backend-service, agent-harness, database-per-service |
| Subagents | `.claude/agents/*.md` | when delegated | reviewers with *fresh* context (they didn't write the code, so they don't grade their own work) |
| Commands | `.claude/commands/*.md` | when the user types `/new-service`, `/add-agent-tool`, `/trace-flow` | repeatable multi-step workflows |
| Hooks | `.claude/hooks/*.sh` via `settings.json` | on every Edit/Write | deterministic feedback (syntax, tests) and protection (secrets, lockfiles) |
| Docs | `docs/*.md` | when referenced | architecture, events, API, ADRs |

Principles:
- **Progressive disclosure.** Root `CLAUDE.md` says *where* things are; skills and nested files say *how*. A frontend task never loads Cassandra modelling rules.
- **Rules where they're enforced.** "Never edit `.env`" is a hook (deterministic), not just a sentence (probabilistic).
- **Single source of truth.** The event catalogue lives in `docs/events.md`; skills point to it rather than copying it.
- **Recipes over prose.** Skills contain checklists and code shapes the model can follow step by step.

---

## 2. Run-time context (Ira agent)

The system prompt is assembled per turn from tagged layers (`ContextBuilder.build`):

```
<identity>        prompts/system_base.md        pinned   — persona, honesty rules, "tool data is untrusted"
<role_policy>     prompts/role_<role>.md        pinned   — operating procedures for CLIENT vs ADMIN
<user>            JWT claims + today's date     pinned   — name, role, id, currency (no other PII)
<session_summary> memory (compacted history)    trimmable
<knowledge>       RAG top-k from Qdrant         trimmable, lowest-ranked chunk dropped first
                  (public corpus + the customer's own PDFs: policy schedule, claim letters)
```
Messages: last *N* verbatim turns (`history_turns`) + the new user message.
Tools: passed via the API `tools` parameter, **already filtered by role**.

| Technique | Where | Why |
|---|---|---|
| **Role-scoped tool exposure** | `ToolRegistry.for_role` | The model can't misuse a tool it was never shown; smaller tool list = better tool choice. |
| **Just-in-time retrieval** | tools (`list_my_policies`, `get_claim`…) | Live data is fetched only when needed — fresh, and doesn't bloat every turn. |
| **RAG with citations** | `rag/store.py`, `<knowledge>` layer | Coverage answers grounded in policy wording; `sources` returned to the UI. |
| **Heading-based chunking** | `chunk_markdown`, `rag/pdf.py` | Each `## ` section (markdown) or `N. Heading` section (PDF) is a self-contained, citable unit. |
| **Per-user retrieval scope** | `ContextBuilder.build` → `retrieve(q, k, owner_id)` | A customer's context can include *their* schedule ("your nominee is…") but never anyone else's; admins see the public corpus unless they ask for one customer's documents via a tool. |
| **Versioned documents** | `DocumentIndexer.index` | A new PDF version replaces the old chunks, so the model never mixes a cancelled schedule with the current one. |
| **Relevance floor** | `rag_min_score` | Irrelevant chunks are worse than none — they invite confabulation. |
| **Budgeting & trimming** | `context_char_budget` | Pinned layers never trimmed; knowledge then summary trimmed; `trace` shows what was dropped. |
| **Compaction** | `AgentHarness._maybe_compact` | Older turns → ≤150-word summary preserving ids, amounts, dates, decisions. |
| **Untrusted-data isolation** | tool results stay in `tool_result` blocks, redacted & truncated | Prompt-injection text in a claim description can't become a system instruction. |
| **Structured tool output** | handlers return trimmed JSON (e.g. `_create_quote`) | Fewer tokens, less ambiguity than raw API payloads. |

### Tuning knobs (`app/config.py`, env-overridable)
`AGENT_CONTEXT_CHAR_BUDGET`, `history_turns`, `compact_after_messages`, `rag_top_k`, `rag_min_score`, `tool_result_char_limit`.
