"""AI quote helper: explain a quote in plain words, grounded in the product's policy wording (RAG).

The premium itself is always calculated by quote-service (deterministic rating engine) — the AI only explains it:
what is covered, what isn't, waiting periods, why the premium is what it is, and practical tips. Every statement is
backed by a wording clause returned in `sources`. Without a model, the same structure is filled from the clauses.
"""
from __future__ import annotations

import json
import logging
import re
from typing import Any

from pydantic import BaseModel, Field, ValidationError

from app.auth import Principal
from harness.tools import Gateway

log = logging.getLogger("agent.quotes")

TOPICS = ("what is covered", "waiting periods", "key exclusions", "how to claim")


class QuoteExplanation(BaseModel):
    summary: str = Field(max_length=600)
    covered: list[str] = Field(default_factory=list, max_length=8)
    not_covered: list[str] = Field(default_factory=list, max_length=8)
    waiting_periods: list[str] = Field(default_factory=list, max_length=6)
    premium_explained: str = Field(default="", max_length=600)
    tips: list[str] = Field(default_factory=list, max_length=5)


SYSTEM = """You explain an insurance quote to a customer in India in plain, friendly English.
Use ONLY the quote facts and the policy wording clauses given. Never invent cover, prices or discounts.
Reply with JSON only:
{"summary": "2 sentences", "covered": ["..."], "not_covered": ["..."], "waiting_periods": ["..."],
 "premium_explained": "why the premium is this amount, using the rating factors", "tips": ["practical tip"]}"""


def wording_for(store, principal: Principal, product: str) -> list[dict[str, str]]:
    seen, out = set(), []
    for topic in TOPICS:
        try:
            hits = store.search(f"{product} policy wording {topic}", 6, principal.id if principal.role != "ADMIN" else None, True)
        except Exception:  # noqa: BLE001
            log.warning("wording search failed", exc_info=True)
            continue
        for h in hits:
            if h.get("product_code") == product and h.get("doc_type") == "POLICY_WORDING" and h.get("heading") not in seen:
                seen.add(h.get("heading"))
                out.append({"heading": h.get("heading", ""), "text": (h.get("text") or "").split("\n", 1)[-1].strip()[:700],
                            "source": h.get("source", "Policy wording")})
                break
    return out


def explain_premium(q: dict[str, Any]) -> str:
    p = q.get("premium") or {}
    parts = [f"₹{p.get('netPremium', 0):,.0f} before tax for ₹{q.get('sumInsured', 0):,.0f} cover over {q.get('termMonths')} months"]
    for f in p.get("factors") or []:
        m = float(f.get("multiplier", 1))
        if abs(m - 1) > 0.001:
            parts.append(f"{f.get('name')}: {'+' if m > 1 else '−'}{abs(m - 1) * 100:.0f}%")
    parts.append(f"plus ₹{p.get('tax', 0):,.0f} GST = ₹{p.get('totalPremium', 0):,.0f}")
    return "; ".join(parts) + "."


def fallback(q: dict[str, Any], clauses: list[dict[str, str]]) -> QuoteExplanation:
    def lines(keyword: str) -> list[str]:
        c = next((c for c in clauses if keyword in c["heading"].lower()), None)
        if not c:
            return []
        return [s.strip(" -•") for s in re.split(r"\n|(?<=\.)\s+", c["text"]) if len(s.strip()) > 15][:4]
    covered = list(q.get("coverage") or [])[:6]
    return QuoteExplanation(
        summary=f"{q.get('productCode')} cover of ₹{q.get('sumInsured', 0):,.0f} for {q.get('termMonths')} months at "
                f"₹{(q.get('premium') or {}).get('totalPremium', 0):,.0f} including GST.",
        covered=covered, not_covered=lines("exclusion"), waiting_periods=lines("waiting"),
        premium_explained=explain_premium(q),
        tips=["Read the waiting periods and exclusions before buying.", "Higher cover costs more but protects against large bills."])


async def explain_quote(gateway: Gateway, store, principal: Principal, quote_id: str, client=None, model: str = "") -> dict[str, Any]:
    q = await gateway.call(principal, "GET", f"/quotes/{quote_id}")  # quote-service: owner or admin
    clauses = wording_for(store, principal, q.get("productCode", ""))
    exp, by = None, "rules-only"
    if client is not None:
        facts = {"product": q.get("productCode"), "sumInsured": q.get("sumInsured"), "termMonths": q.get("termMonths"),
                 "premium": q.get("premium"), "coverageListed": q.get("coverage"), "insured": q.get("insured"),
                 "clauses": [{"heading": c["heading"], "text": c["text"][:500]} for c in clauses]}
        try:
            resp = await client.messages.create(model=model, max_tokens=900, system=SYSTEM,
                                                messages=[{"role": "user", "content": json.dumps(facts, ensure_ascii=False, default=str)}])
            text = re.sub(r"<think>.*?(</think>|$)", "", "".join(getattr(b, "text", "") for b in resp.content
                                                                 if getattr(b, "type", "") == "text"), flags=re.S)
            s, e = text.find("{"), text.rfind("}")
            if s >= 0 and e > s:
                exp = QuoteExplanation.model_validate(json.loads(text[s:e + 1]))
                by = model
        except (ValueError, ValidationError):
            log.warning("quote explanation was not valid JSON")
        except Exception:  # noqa: BLE001
            log.warning("quote explanation failed", exc_info=True)
    exp = exp or fallback(q, clauses)
    if not exp.premium_explained:
        exp.premium_explained = explain_premium(q)
    return {"quoteId": q.get("id", quote_id), "productCode": q.get("productCode"), **exp.model_dump(),
            "sources": [{"heading": c["heading"], "source": c["source"]} for c in clauses], "explainedBy": by}
