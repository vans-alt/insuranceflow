"""Record-access guard: what the AI may see, checked AFTER every tool call.

Every tool calls the gateway with the *user's* token, so each service already enforces ownership. This is the
second lock on the same door (defence in depth): if any service ever returned a record that belongs to another
customer — a bug, a misconfigured filter — the record is dropped before the model can read it, and the denial
is written to the audit trail.

Rules (CLIENT callers; ADMIN callers are trusted but still audited):
  • a dict carrying customerId / ownerId / customer_id / owner_id must equal the caller's id,
    unless it is explicitly PUBLIC (policy wordings, product information);
  • fraud fields never reach a client (fraudScore, fraudFlags, fraudReasons, riskBand, aiAssessment).
"""
from __future__ import annotations

from typing import Any

OWNER_KEYS = ("customerId", "ownerId", "customer_id", "owner_id")
ADMIN_ONLY_KEYS = ("fraudScore", "fraudFlags", "fraudReasons", "riskBand", "aiAssessment", "kycHistory")


class RecordAccessGuard:
    def filter(self, role: str, user_id: str, data: Any) -> tuple[Any, int]:
        """Returns (filtered data, number of records removed)."""
        if role == "ADMIN":
            return data, 0
        removed = 0

        def visit(node: Any) -> Any:
            nonlocal removed
            if isinstance(node, list):
                kept = []
                for item in node:
                    v = visit(item)
                    if v is not _DROP:
                        kept.append(v)
                return kept
            if isinstance(node, dict):
                owner = next((node[k] for k in OWNER_KEYS if node.get(k)), None)
                if owner and owner != user_id and str(node.get("visibility", "")).upper() != "PUBLIC":
                    removed += 1
                    return _DROP
                out = {}
                for k, v in node.items():
                    if k in ADMIN_ONLY_KEYS:
                        continue
                    vv = visit(v)
                    if vv is not _DROP:
                        out[k] = vv
                return out
            return node

        result = visit(data)
        if result is _DROP:
            return {"error": "This record belongs to another customer and can't be shown."}, removed
        return result, removed


_DROP = object()


class AccessAudit:
    """Audit adapter for background AI work (claim assessment, KYC verification) — same table as chat tool calls."""

    def __init__(self, memory):
        self.memory = memory

    def record(self, actor: str, role: str, action: str, resource: str, *, allowed: bool, reason: str = "") -> None:
        try:
            self.memory.audit("system", actor, role, f"{action} {resource}"[:200], reason[:300], "OK" if allowed else "DENIED", 0)
        except Exception:  # noqa: BLE001 — auditing must never break the work it records
            pass
