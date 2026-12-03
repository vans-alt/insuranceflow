# Harness engineering — Agent = Model + Harness

The model (Claude) is a reasoning engine. On its own it can't call services, remember a conversation,
respect permissions or stop itself. The **harness** is all the deterministic software around the model
that makes it a safe, useful product. In InsureFlow it lives in `services/agent-service/harness/`.

```mermaid
flowchart LR
  U[User msg + JWT] --> G1{Input guardrails<br/>length · injection · PII flags}
  G1 -- blocked --> R1[Deterministic refusal<br/>no tokens spent]
  G1 -- ok --> CTX[Context builder<br/>layers + RAG + budget]
  CTX --> M((Claude))
  M -- tool_use --> P{Permission<br/>role allowlist}
  P -- denied --> M
  P -- ok --> V{Validate args<br/>pydantic}
  V -- invalid --> M
  V -- READ --> X[Execute via gateway<br/>with user's JWT]
  V -- WRITE --> H[Pending action<br/>→ Confirm card in UI]
  X --> S[Redact + truncate result] --> M
  H --> M
  M -- end_turn --> G2{Output guardrails<br/>PII redaction}
  G2 --> MEM[(Memory: messages,<br/>summary, audit)] --> OUT[reply + pending_actions + sources + trace]
```

## Components

| Component | File | What it guarantees |
|---|---|---|
| **Agent loop** | `loop.py` | `max_steps` LLM calls and `max_tool_calls_per_turn` per turn — no runaway cost. Every step traced. |
| **Tool registry** | `tools.py` | Typed args (pydantic → JSON schema), role allowlist, READ/WRITE risk class, single HTTP path through the gateway. |
| **Delegated identity** | `Gateway.call` | Agent uses the **user's own JWT** + `x-actor: ai-agent`. It can never exceed the user's permissions; services log the actor. |
| **Human-in-the-loop** | `_execute`, `confirm_action` | WRITE tools return `CONFIRMATION_REQUIRED`; the UI shows a card; on Confirm the harness executes **the exact approved arguments** deterministically (not via the model). Each action confirms at most once (atomic status update). |
| **Dual control** | `claim_approval_dual_control_inr` | Admin approvals ≥ ₹2,00,000 are labelled as needing a second reviewer. |
| **Capability absence** | — | No tool for payments, bank details, or other users' data. The safest permission is one that doesn't exist. |
| **Guardrails** | `guardrails.py` | Injection patterns refused before the model is called; PII (Aadhaar, PAN, card, CVV) redacted from tool results, replies, memory and audit. |
| **Self-correction** | `_execute` | Invalid args / tool errors go back to the model as `is_error` tool results so it can fix the call or ask the user. |
| **Memory** | `memory.py` | Sessions bound to user id (no cross-user session hijack), rolling summary, pending actions, audit log. |
| **Private RAG** | `rag/store.py`, `rag/documents.py` | Customers' PDFs are indexed with `visibility`/`owner_id`; the filter runs **inside the vector query** with the caller's id, so a prompt can't widen it. Private documents without an owner are refused at indexing. |
| **Model portability** | `harness/llm.py` | Same invariants on Claude or gpt-oss-20b (Azure ML). If the endpoint lacks native tool calling, `LLM_TOOL_MODE=auto` switches to prompted tool calls; role scoping, validation and confirmation are unchanged because they live in the harness. |
| **Graceful degradation** | `main.py`, `rag/store.py` | No API key → helpful message; Qdrant down → in-memory store; embedding model unavailable → hash embedder. |
| **Observability** | `AgentResult.trace`, `audit` table | Per-turn trace (context layers, trimmed chunks, each LLM step, each tool outcome + latency) and token usage. |

## Verification layers
1. **Unit tests** (`tests/`, no network) — a scripted `FakeModel` proves harness invariants: clients never see admin tools, WRITE tools never execute without confirmation, confirmations can't be replayed or stolen, hallucinated tools are denied, budgets stop loops, injections never reach the model.
2. **Evals** (`evals/cases.yaml`) — the real model inside the real harness with stubbed services; checks behaviour (uses RAG for coverage questions, asks for missing age before quoting, never claims a write is done before confirmation, follows the admin review procedure).
3. **Contract fixtures** — `tests/fixtures/*.pdf` are rendered by document-service; the agent's chunker must split them into their sections. If either side changes the layout, a test fails.
4. **Claude Code hooks** — editing `harness/*.py` re-runs the harness tests automatically.

## Why not put these rules in the prompt?
Prompts shape *behaviour*; the harness enforces *invariants*. Everything that must hold every time —
permissions, money, PII, confirmation, budgets — is code. The prompt tells the model the procedure so it
behaves well; the harness makes sure that when it doesn't, nothing bad happens.
