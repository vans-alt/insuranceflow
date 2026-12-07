"""The agent loop — Model + Harness.

  user msg ─▶ guardrails.check_user_input
           ─▶ context.build (layers + RAG)                         ┐
           ─▶ model(messages, tools=registry.for_role(role))       │  ≤ max_steps
               └─ tool_use? ─▶ permission ─▶ validate args ─▶      │
                               READ  → execute via gateway         │
                               WRITE → create PendingAction,       │
                                       return CONFIRMATION_REQUIRED│
                  tool_result (redacted, truncated) ─▶ model ──────┘
           ─▶ guardrails.check_output ─▶ memory.append ─▶ maybe_compact
           ─▶ AgentResult(reply, pending_actions, sources, trace)
"""
from __future__ import annotations

import json
import logging
import time
import uuid
from dataclasses import asdict, dataclass, field
from typing import Any

from pydantic import ValidationError

from app.auth import Principal

from .access import RecordAccessGuard
from .context import ContextBuilder
from .guardrails import Guardrails, redact
from .memory import SessionStore
from .tools import Gateway, Risk, ToolError, ToolRegistry

log = logging.getLogger("agent.harness")


@dataclass
class TraceStep:
    kind: str  # llm | tool | guard | context
    name: str
    detail: dict[str, Any]
    ms: int = 0


@dataclass
class AgentResult:
    session_id: str
    reply: str
    pending_actions: list[dict] = field(default_factory=list)
    sources: list[dict] = field(default_factory=list)
    trace_id: str = ""
    trace: list[dict] = field(default_factory=list)
    usage: dict[str, int] = field(default_factory=lambda: {"input_tokens": 0, "output_tokens": 0})


class AgentHarness:
    def __init__(self, *, settings, client, registry: ToolRegistry, memory: SessionStore, context: ContextBuilder, guard: Guardrails, gateway: Gateway):
        self.s = settings
        self.client = client  # anthropic.AsyncAnthropic (or a fake in tests)
        self.registry = registry
        self.memory = memory
        self.context = context
        self.guard = guard
        self.gateway = gateway
        self.access = RecordAccessGuard()

    # ─────────────────────────────── main turn ───────────────────────────────
    async def run(self, principal: Principal, session_id: str | None, user_message: str) -> AgentResult:
        session = self.memory.get_or_create(session_id, principal.id, principal.role)
        result = AgentResult(session_id=session.id, reply="", trace_id=str(uuid.uuid4()))
        trace: list[TraceStep] = []

        decision = self.guard.check_user_input(user_message, principal.role, principal.id, principal.email)
        trace.append(TraceStep("guard", "input", {"allowed": decision.allowed, "flags": decision.flags}))
        if not decision.allowed:
            self.memory.audit(session.id, principal.id, principal.role, "prompt_validation", ",".join(decision.flags), "BLOCKED", 0)
            result.reply = decision.reason
            result.trace = [asdict(t) for t in trace]
            return result
        user_message = decision.cleaned or user_message

        if self.client is None:
            result.reply = "The AI assistant isn't configured yet (set ANTHROPIC_API_KEY, or LLM_PROVIDER=openai with LLM_BASE_URL/LLM_API_KEY). You can still use every feature from the menu."
            return result

        ctx = self.context.build(principal, user_message, session.summary)
        result.sources = ctx.sources
        trace.append(TraceStep("context", "build", {"layers": ctx.layers, "approx_tokens": ctx.approx_tokens, "trimmed": ctx.trimmed}))

        tools = self.registry.for_role(principal.role)
        tool_schemas = [t.schema() for t in tools]
        messages: list[dict[str, Any]] = self.memory.recent(session.id, self.s.history_turns)
        messages.append({"role": "user", "content": user_message})

        tool_calls = 0
        reply = ""
        for step in range(self.s.max_steps):
            t0 = time.perf_counter()
            try:
                resp = await self.client.messages.create(
                    model=self.s.model, max_tokens=self.s.max_output_tokens, system=ctx.system, tools=tool_schemas, messages=messages,
                )
            except Exception as exc:  # rate limit / provider outage — degrade, don't 500
                log.warning("model call failed: %s", exc)
                trace.append(TraceStep("llm", self.s.model, {"step": step, "error": str(exc)[:200]}, int((time.perf_counter() - t0) * 1000)))
                reply = "I couldn't reach the AI model just now (it may be rate-limited). Please try again in a minute."
                break
            result.usage["input_tokens"] += getattr(resp.usage, "input_tokens", 0)
            result.usage["output_tokens"] += getattr(resp.usage, "output_tokens", 0)
            trace.append(TraceStep("llm", self.s.model, {"step": step, "stop_reason": resp.stop_reason}, int((time.perf_counter() - t0) * 1000)))

            if resp.stop_reason != "tool_use":
                reply = "".join(b.text for b in resp.content if b.type == "text").strip()
                break

            messages.append({"role": "assistant", "content": [self._block_to_param(b) for b in resp.content]})
            tool_results = []
            for block in (b for b in resp.content if b.type == "tool_use"):
                tool_calls += 1
                if tool_calls > self.s.max_tool_calls_per_turn:
                    payload, is_error = {"error": "Tool-call budget for this turn exhausted. Summarise what you have."}, True
                else:
                    payload, is_error = await self._execute(principal, session.id, block.name, block.input, trace, result)
                tool_results.append({
                    "type": "tool_result",
                    "tool_use_id": block.id,
                    "content": self.guard.sanitize_tool_result(json.dumps(payload, default=str), self.s.tool_result_char_limit),
                    "is_error": is_error,
                })
            messages.append({"role": "user", "content": tool_results})
        else:
            reply = "I wasn't able to finish that within my step limit. Could you narrow the request down?"
            trace.append(TraceStep("guard", "max_steps", {"limit": self.s.max_steps}))

        result.reply = self.guard.check_output(reply) or "Done."
        self.memory.append(session.id, "user", redact(user_message))
        self.memory.append(session.id, "assistant", result.reply)
        await self._maybe_compact(session.id)
        result.trace = [asdict(t) for t in trace]
        log.info("agent.turn", extra={"trace_id": result.trace_id, "session": session.id, "steps": len([t for t in trace if t.kind == "llm"]), "tool_calls": tool_calls, **result.usage})
        return result

    # ─────────────────────────────── tool execution ───────────────────────────────
    async def _execute(self, principal: Principal, session_id: str, name: str, raw_args: dict, trace: list[TraceStep], result: AgentResult) -> tuple[Any, bool]:
        t0 = time.perf_counter()
        tool = self.registry.get(name)
        if tool is None:
            return {"error": f"Unknown tool {name}"}, True

        perm = self.guard.check_tool_allowed(principal.role, tool.roles)  # defence in depth: model never saw it, but check anyway
        if not perm.allowed:
            self.memory.audit(session_id, principal.id, principal.role, name, redact(json.dumps(raw_args)), "DENIED", 0)
            trace.append(TraceStep("guard", "tool_denied", {"tool": name}))
            return {"error": perm.reason}, True

        try:
            args = tool.args.model_validate(raw_args or {})
        except ValidationError as exc:  # let the model self-correct
            return {"error": "Invalid arguments", "details": json.loads(exc.json(include_url=False))}, True

        if tool.risk == Risk.WRITE:
            summary = tool.summarize(args)
            if principal.role == "ADMIN" and name == "decide_claim" and args.decision == "APPROVED" and (args.approved_amount or 0) >= self.s.claim_approval_dual_control_inr:
                summary += " ⚠ above dual-control threshold — a second reviewer should co-sign"
            action = self.memory.create_pending(session_id, principal.id, name, args.model_dump(), summary)
            result.pending_actions.append({"id": action.id, "tool": name, "summary": summary})
            self.memory.audit(session_id, principal.id, principal.role, name, redact(json.dumps(args.model_dump())), "PENDING_CONFIRMATION", 0)
            trace.append(TraceStep("tool", name, {"status": "CONFIRMATION_REQUIRED", "action_id": action.id}))
            return {
                "status": "CONFIRMATION_REQUIRED",
                "action_id": action.id,
                "message": "Not executed yet. The user sees a Confirm button for this action. Tell them what will happen and ask them to confirm.",
            }, False

        return await self._invoke(principal, session_id, tool, args, trace, t0)

    async def _invoke(self, principal, session_id, tool, args, trace, t0) -> tuple[Any, bool]:
        try:
            data = await tool.handler(self.gateway, principal, args)
            outcome, is_error = "OK", False
            data, removed = self.access.filter(principal.role, principal.id, data)  # second lock: record ownership
            if removed:
                outcome = f"OK ({removed} record(s) withheld: other customer)"
                self.memory.audit(session_id, principal.id, principal.role, tool.name, f"{removed} foreign record(s) dropped", "DENIED_RECORD", 0)
                trace.append(TraceStep("guard", "record_access", {"tool": tool.name, "withheld": removed}))
        except ToolError as exc:
            data, outcome, is_error = {"error": str(exc)}, "ERROR", True
        except Exception as exc:  # network etc. — never crash the turn
            log.exception("tool crashed")
            data, outcome, is_error = {"error": f"Tool failed: {type(exc).__name__}"}, "ERROR", True
        ms = int((time.perf_counter() - t0) * 1000)
        self.memory.audit(session_id, principal.id, principal.role, tool.name, redact(json.dumps(args.model_dump())), outcome, ms)
        trace.append(TraceStep("tool", tool.name, {"outcome": outcome}, ms))
        return data, is_error

    # ─────────────────────────────── human-in-the-loop ───────────────────────────────
    async def confirm_action(self, principal: Principal, action_id: str, approve: bool) -> dict:
        action = self.memory.get_pending(action_id)
        if not action or action.user_id != principal.id:
            raise PermissionError("Action not found")
        if action.status != "PENDING":
            return {"status": action.status, "message": "Action already resolved"}
        if not approve:
            self.memory.resolve_pending(action_id, "REJECTED")
            self.memory.append(action.session_id, "user", f"[system note] (User cancelled: {action.summary})")
            self.memory.append(action.session_id, "assistant", "Noted — not executed.")
            return {"status": "REJECTED"}
        if not self.memory.resolve_pending(action_id, "EXECUTING"):
            return {"status": "CONFLICT", "message": "Action already resolved"}

        tool = self.registry.get(action.tool)
        args = tool.args.model_validate(action.args)
        trace: list[TraceStep] = []
        # Executes deterministically, NOT through the model: the user approved exactly these arguments.
        data, is_error = await self._invoke(principal, action.session_id, tool, args, trace, time.perf_counter())
        status = "FAILED" if is_error else "EXECUTED"
        self.memory.finish_pending(action_id, status, data)
        note = f"(User confirmed: {action.summary} → {status}: {redact(json.dumps(data, default=str))[:500]})"
        self.memory.append(action.session_id, "user", "[system note] " + note)
        self.memory.append(action.session_id, "assistant", "Noted.")
        return {"status": status, "result": data}

    # ─────────────────────────────── memory compaction ───────────────────────────────
    async def _maybe_compact(self, session_id: str) -> None:
        rows = self.memory.uncompacted(session_id)
        if len(rows) <= self.s.compact_after_messages:
            return
        keep = self.s.history_turns * 2
        old = rows[:-keep]
        transcript = "\n".join(f"{r['role']}: {r['content']}" for r in old)
        session = self.memory.get(session_id)
        prev = session.summary if session else ""
        try:
            resp = await self.client.messages.create(
                model=self.s.model,
                max_tokens=400,
                system="Summarise this insurance support conversation for your own future reference. Keep: ids (policy, claim, quote), amounts, dates, decisions, open questions. Drop pleasantries. Max 150 words.",
                messages=[{"role": "user", "content": f"Previous summary:\n{prev}\n\nNew messages:\n{transcript}"}],
            )
            summary = "".join(b.text for b in resp.content if b.type == "text")
            self.memory.set_summary(session_id, redact(summary))
            self.memory.mark_compacted([r["id"] for r in old])
        except Exception:  # compaction is best-effort
            log.warning("compaction failed", exc_info=True)

    @staticmethod
    def _block_to_param(b) -> dict[str, Any]:
        if b.type == "text":
            return {"type": "text", "text": b.text}
        if b.type == "tool_use":
            return {"type": "tool_use", "id": b.id, "name": b.name, "input": b.input}
        raise ValueError(f"unexpected block type {b.type}")
