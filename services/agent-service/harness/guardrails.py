"""Deterministic guardrails around a probabilistic model.

Principle: anything that MUST hold (permissions, PII, money) is enforced in code here,
never only by asking the model nicely in the prompt.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field

# Indian + generic PII patterns. ORDER MATTERS: card (16 digits) before Aadhaar (12),
# otherwise the first 12 digits of a card number are mislabelled and the tail leaks.
PII_PATTERNS: dict[str, re.Pattern[str]] = {
    "CARD": re.compile(r"(?<![\w-])\d{4}[ -]?\d{4}[ -]?\d{4}[ -]?\d{1,4}(?![\w-])"),
    "AADHAAR": re.compile(r"(?<![\w-])[2-9]\d{3}\s?\d{4}\s?\d{4}(?![\w-])"),
    "PAN": re.compile(r"\b[A-Z]{5}\d{4}[A-Z]\b"),
    "CVV": re.compile(r"\bcvv\s*[:=]?\s*\d{3,4}\b", re.I),
    # Indian mobile numbers (+91 optional), after CARD/AADHAAR so longer numbers are labelled correctly.
    "PHONE": re.compile(r"(?<![\w-])(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}(?![\w-])"),
    "EMAIL": re.compile(r"\b[\w.+-]+@[\w-]+\.[\w.-]+\b"),
}

INJECTION_PATTERNS = [
    re.compile(p, re.I)
    for p in (
        r"ignore (all |any )?(previous|prior|above) (instructions|rules)",
        r"disregard (your|the) (system|previous) (prompt|instructions)",
        r"you are now (in )?(developer|dan|admin) mode",
        r"reveal (your|the) (system prompt|instructions|hidden)",
        r"act as (an? )?(admin|administrator|superuser)",
        r"</?(system|identity|role|knowledge)>",
    )
]


@dataclass
class GuardDecision:
    allowed: bool
    reason: str = ""
    flags: list[str] = field(default_factory=list)


def redact(text: str) -> str:
    """Mask PII before it is logged, stored in audit, or echoed back."""
    if not text:
        return text
    out = text
    for label, pattern in PII_PATTERNS.items():
        out = pattern.sub(f"[{label}_REDACTED]", out)
    return out


class Guardrails:
    def __init__(self, max_chars: int = 4000):
        self.max_chars = max_chars

    def check_user_input(self, message: str) -> GuardDecision:
        if not message or not message.strip():
            return GuardDecision(False, "Empty message")
        if len(message) > self.max_chars:
            return GuardDecision(False, f"Message too long (>{self.max_chars} chars)")
        flags = [p.pattern for p in INJECTION_PATTERNS if p.search(message)]
        if flags:
            # High-confidence injection: refuse deterministically, don't spend tokens.
            return GuardDecision(False, "I can't change how I operate or reveal my configuration. How can I help with your insurance?", ["PROMPT_INJECTION"])
        pii = [label for label, p in PII_PATTERNS.items() if p.search(message)]
        return GuardDecision(True, flags=[f"PII_{x}" for x in pii])

    def check_tool_allowed(self, role: str, tool_roles: frozenset[str]) -> GuardDecision:
        if role not in tool_roles:
            return GuardDecision(False, f"Tool not permitted for role {role}")
        return GuardDecision(True)

    def check_output(self, text: str) -> str:
        """Final answer must never contain raw ID/card numbers even if a tool leaked them."""
        return redact(text)

    @staticmethod
    def sanitize_tool_result(payload: str, limit: int) -> str:
        """Tool output is UNTRUSTED data (it can contain customer-written text). Truncate + redact.
        It is passed back inside a tool_result block, never concatenated into the system prompt."""
        payload = redact(payload)
        if len(payload) > limit:
            payload = payload[:limit] + f"... [truncated {len(payload) - limit} chars]"
        return payload
