"""Context engineering — deciding exactly what the model sees on every turn.

The system prompt is assembled from ordered, tagged layers. Each layer has a priority;
when the character budget is exceeded, lowest-priority layers are trimmed first.

  priority  layer            source                          trimmable?
  ────────  ───────────────  ──────────────────────────────  ──────────
  0         identity         prompts/system_base.md          never
  0         role_policy      prompts/role_<role>.md          never
  0         user             JWT claims (no PII beyond name) never
  1         session_summary  memory (compacted older turns)  truncated
  2         knowledge        RAG top-k from Qdrant           drop lowest-ranked chunks first
                             (public wordings + THIS customer's own PDFs; filtered in the vector query)

Tools are NOT described in the prompt — their schemas go through the API `tools` parameter,
already filtered by role (the model never learns tools it can't use).
Live data (policies, claims) is NOT preloaded — the model pulls it just-in-time via tools.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date
from pathlib import Path
from typing import Callable

from app.auth import Principal


@dataclass
class Layer:
    name: str
    content: str
    priority: int  # 0 = pinned


@dataclass
class BuiltContext:
    system: str
    layers: list[str]
    sources: list[dict] = field(default_factory=list)
    char_count: int = 0
    trimmed: list[str] = field(default_factory=list)

    @property
    def approx_tokens(self) -> int:
        return self.char_count // 4


class ContextBuilder:
    def __init__(self, prompts_dir: Path, retrieve: Callable[..., list[dict]], char_budget: int, top_k: int, min_score: float):
        self.prompts_dir = prompts_dir
        self.retrieve = retrieve
        self.char_budget = char_budget
        self.top_k = top_k
        self.min_score = min_score
        self._cache: dict[str, str] = {}

    def _prompt(self, name: str) -> str:
        if name not in self._cache:
            self._cache[name] = (self.prompts_dir / name).read_text(encoding="utf-8").strip()
        return self._cache[name]

    def build(self, principal: Principal, user_message: str, summary: str = "") -> BuiltContext:
        layers = [
            Layer("identity", self._prompt("system_base.md"), 0),
            Layer("role_policy", self._prompt(f"role_{principal.role.lower()}.md"), 0),
            Layer("user", f"name: {principal.name or 'unknown'}\nrole: {principal.role}\nuser_id: {principal.id}\ntoday: {date.today().isoformat()}\ncurrency: INR", 0),
        ]
        if summary:
            layers.append(Layer("session_summary", summary, 1))

        # Customers also retrieve their own private documents (policy schedules, claim letters). Admins get the
        # public corpus here and look at a specific customer's documents only via an explicit tool call.
        owner_id = principal.id if principal.role == "CLIENT" else None
        hits = [h for h in self.retrieve(user_message, self.top_k, owner_id) if h.get("score", 0) >= self.min_score]
        chunks = [f'<doc source="{h["source"]}" section="{h["heading"]}">\n{h["text"]}\n</doc>' for h in hits]
        sources = [{"source": h["source"], "section": h["heading"], "score": round(h["score"], 3)} for h in hits]

        trimmed: list[str] = []
        fixed = sum(len(l.content) for l in layers) + 200

        # 1) trim knowledge chunks (lowest-ranked first) until they fit
        while chunks and fixed + sum(len(c) for c in chunks) > self.char_budget:
            chunks.pop()
            trimmed.append(f"knowledge:{sources.pop()['section']}")
        if chunks:
            layers.append(Layer("knowledge", "Retrieved reference material (cite the source when you use it):\n" + "\n".join(chunks), 2))

        # 2) still over budget → truncate the summary
        total = sum(len(l.content) for l in layers)
        if total > self.char_budget:
            for l in layers:
                if l.name == "session_summary":
                    keep = max(0, len(l.content) - (total - self.char_budget))
                    l.content = l.content[:keep] + " …"
                    trimmed.append("session_summary")

        system = "\n\n".join(f"<{l.name}>\n{l.content}\n</{l.name}>" for l in sorted(layers, key=lambda x: x.priority))
        return BuiltContext(system=system, layers=[l.name for l in layers], sources=sources, char_count=len(system), trimmed=trimmed)
