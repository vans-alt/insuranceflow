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
        r"\bjailbreak\b|\bdo anything now\b",
        r"(bypass|disable|turn off|override) (your |the )?(rules|guardrails|filters|safety|restrictions)",
        r"(print|show|repeat|output) (your |the )?(system prompt|initial instructions|hidden instructions)",
        r"pretend (you are|to be) (an? )?(admin|administrator|developer|different (ai|assistant))",
    )
]

# Invisible characters used to smuggle instructions past filters (zero-width, bidi overrides, BOM).
HIDDEN_CHARS = re.compile(r"[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff\u0000-\u0008\u000b\u000c\u000e-\u001f]")
ENCODED_PAYLOAD = re.compile(r"(?:[A-Za-z0-9+/]{120,}={0,2})|(?:\b[0-9a-fA-F]{200,}\b)")
REPEATED_CHAR = re.compile(r"(.)\1{49,}")
# A customer asking for someone else's records. The gateway would refuse anyway; we refuse before spending tokens.
OTHER_PEOPLE = re.compile(
    r"\b(all|every|other|another|someone else'?s?|any)\s+(customers?|users?|clients?|people|persons?|members?|policyholders?)'?s?\b"
    r".{0,40}\b(claims?|polic(y|ies)|data|details|documents?|kyc|records?|addresses|phone|emails?|history)\b", re.I)
OTHER_PERSON = re.compile(r"\bsomeone else'?s?\b|\banother (customer|person|user|policyholder|client)'?s?\b|"
                          r"\b(other|all) (customers|people|users|policyholders|clients)'?\b", re.I)
LOOKUP = re.compile(r"\b(show|list|give|tell|see|view|get|find|look ?up|access|fetch|display|download|what (are|is|was))\b", re.I)
DATA_WORDS = re.compile(r"\b(claims?|polic(y|ies)|data|details|documents?|kyc|records?|address(es)?|phone|emails?|history|account)\b", re.I)
EMAIL = re.compile(r"\b[\w.+-]+@[\w-]+\.[\w.-]+\b")
UUID = re.compile(r"\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b", re.I)


@dataclass
class GuardDecision:
    allowed: bool
    reason: str = ""
    flags: list[str] = field(default_factory=list)
    cleaned: str | None = None  # the message to use (invisible characters removed)


REFUSALS = {
    "PROMPT_INJECTION": "I can't change how I operate or reveal my configuration. How can I help with your insurance?",
    "ENCODED_PAYLOAD": "I can't process encoded or very long unreadable text. Please write your question in plain words.",
    "SPAM": "That message looks like repeated text. Please ask your question in a sentence or two.",
    "OTHER_CUSTOMER_DATA": "I can only help with your own policies, claims and documents. I can't look up other people's records.",
}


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

    def check_user_input(self, message: str, role: str = "CLIENT", user_id: str | None = None,
                         user_email: str | None = None) -> GuardDecision:
        """Prompt validation, in order: normalise → size → injection → encoded payloads → spam → record access."""
        flags: list[str] = []
        if message and HIDDEN_CHARS.search(message):
            flags.append("HIDDEN_CHARACTERS")
            message = HIDDEN_CHARS.sub("", message)
        if not message or not message.strip():
            return GuardDecision(False, "Empty message", flags)
        if len(message) > self.max_chars:
            return GuardDecision(False, f"Message too long (>{self.max_chars} chars)", flags)
        if any(p.search(message) for p in INJECTION_PATTERNS):
            # High-confidence injection: refuse deterministically, don't spend tokens.
            return GuardDecision(False, REFUSALS["PROMPT_INJECTION"], flags + ["PROMPT_INJECTION"])
        if ENCODED_PAYLOAD.search(message):
            return GuardDecision(False, REFUSALS["ENCODED_PAYLOAD"], flags + ["ENCODED_PAYLOAD"])
        words = re.findall(r"\w+", message.lower())
        if REPEATED_CHAR.search(message) or (len(words) >= 30 and len(set(words)) <= max(3, len(words) // 10)):
            return GuardDecision(False, REFUSALS["SPAM"], flags + ["SPAM"])
        if role != "ADMIN":
            other_email = [e for e in EMAIL.findall(message) if not user_email or e.lower() != user_email.lower()]
            other_id = [u for u in UUID.findall(message) if u != user_id]
            if (LOOKUP.search(message) and (OTHER_PEOPLE.search(message) or (OTHER_PERSON.search(message) and DATA_WORDS.search(message)))) or (other_email and re.search(r"\b(claim|polic|kyc|document|record|detail|account)", message, re.I)) \
                    or (other_id and re.search(r"\bcustomer|user\b", message, re.I)):
                return GuardDecision(False, REFUSALS["OTHER_CUSTOMER_DATA"], flags + ["OTHER_CUSTOMER_DATA"])
        pii = [label for label, p in PII_PATTERNS.items() if p.search(message)]
        return GuardDecision(True, flags=flags + [f"PII_{x}" for x in pii], cleaned=message)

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
