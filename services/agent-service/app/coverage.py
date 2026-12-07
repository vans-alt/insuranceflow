"""Coverage validation with the policy wording quoted from RAG.

policy-service decides each check deterministically (POST /policies/{id}/coverage-check, called with the USER's token,
so ownership is enforced there). Here every check is paired with the clause of that product's policy wording that
governs it — found by vector search in the caller's visible documents — and, if a model is configured, a short
plain-language explanation is added. Without a model the result is the same minus the explanation.
"""
from __future__ import annotations

import json
import logging
import re
from typing import Any

from app.auth import Principal
from harness.tools import Gateway

log = logging.getLogger("agent.coverage")

ACCIDENT_WORDS = re.compile(r"\b(accident|fell|fall|fracture|injur|collision|crash|road traffic|rta|burn|bitten|slipped)", re.I)


def infer_cause(product: str, description: str) -> str:
    if product not in ("HEALTH", "TRAVEL"):
        return "OTHER"
    return "ACCIDENT" if ACCIDENT_WORDS.search(description or "") else "ILLNESS"


def wording_clause(store, principal: Principal | None, product: str, clause: str, context: str) -> dict[str, str] | None:
    """Best matching section of THIS product's policy wording for a check's clause name."""
    try:
        hits = store.search(f"{product} policy wording {clause}. {context}", 8,
                            principal.id if principal and principal.role != "ADMIN" else None, True)
    except Exception:  # noqa: BLE001
        log.warning("wording search failed", exc_info=True)
        return None
    mine = [h for h in hits if h.get("product_code") == product and h.get("doc_type") == "POLICY_WORDING"]
    best = next((h for h in mine if clause.lower() in (h.get("heading") or "").lower()), mine[0] if mine else None)
    if not best:
        return None
    text = (best.get("text") or "").split("\n", 1)[-1].strip()
    return {"heading": best.get("heading", ""), "text": text[:600], "source": best.get("source", "Policy wording")}


EXPLAIN_SYSTEM = """You explain an insurance coverage check to a customer in India in plain, friendly English.
You get the automatic checks and the policy wording clauses. In 2-4 short sentences say whether the incident looks
covered, what limits or waiting periods apply and what the customer should do next. Quote clause names, never invent
cover that the checks don't show, and remind them it is indicative until the claim documents are reviewed.
Reply with the explanation text only."""


async def coverage_with_clauses(gateway: Gateway, store, principal: Principal, policy_id: str, body: dict[str, Any],
                                client=None, model: str = "") -> dict[str, Any]:
    result = await gateway.call(principal, "POST", f"/policies/{policy_id}/coverage-check", json=body)
    product = result.get("productCode", "")
    cache: dict[str, dict | None] = {}
    for c in result.get("checks", []):
        clause = c.get("clause") or ""
        if clause not in cache:
            cache[clause] = wording_clause(store, principal, product, clause, f"{body.get('claimType', '')} {body.get('cause', '')} {c.get('detail', '')}")
        if cache[clause]:
            c["wording"] = cache[clause]
    result["clauses"] = [v for v in cache.values() if v]
    result["explanation"] = default_explanation(result)
    if client is not None:
        try:
            facts = {"verdict": result["verdict"], "maxPayable": result.get("maxPayable"),
                     "checks": [{k: c.get(k) for k in ("label", "status", "detail", "clause")} for c in result["checks"]],
                     "clauses": [{"heading": w["heading"], "text": w["text"][:400]} for w in result["clauses"]]}
            resp = await client.messages.create(model=model, max_tokens=400, system=EXPLAIN_SYSTEM,
                                                messages=[{"role": "user", "content": json.dumps(facts, ensure_ascii=False)}])
            text = re.sub(r"<think>.*?(</think>|$)", "", "".join(getattr(b, "text", "") for b in resp.content
                                                                 if getattr(b, "type", "") == "text"), flags=re.S).strip()
            if text:
                result["explanation"] = text[:800]
                result["explainedBy"] = model
        except Exception:  # noqa: BLE001 — the deterministic result stands on its own
            log.warning("coverage explanation failed", exc_info=True)
    return result


def default_explanation(r: dict[str, Any]) -> str:
    fails = [c for c in r.get("checks", []) if c["status"] == "FAIL"]
    warns = [c for c in r.get("checks", []) if c["status"] == "WARN"]
    if fails:
        return "This doesn't look covered: " + "; ".join(f"{c['label'].lower()} — {c['detail']}" for c in fails) + \
               ". This is an indicative check; you can still file a claim and a claims officer will review it."
    if warns:
        return "This looks partly covered: " + "; ".join(c["detail"] for c in warns) + \
               f". Up to ₹{r.get('maxPayable', 0):,.0f} may be payable, subject to your documents."
    return f"This looks covered, up to ₹{r.get('maxPayable', 0):,.0f}, subject to the claim documents."
