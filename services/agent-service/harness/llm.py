"""Model adapters — the swappable "Model" half of Model + Harness.

The harness speaks the Anthropic Messages shape (content blocks, tool_use / tool_result, stop_reason).
`OpenAICompatClient` lets any OpenAI-compatible endpoint stand in for it, by translating requests and
responses at the boundary:

    Groq      LLM_BASE_URL=https://api.groq.com/openai/v1
    Ollama    LLM_BASE_URL=http://host.docker.internal:11434/v1   (key: any string)
    Azure ML  LLM_BASE_URL=https://<endpoint>.<region>.inference.ml.azure.com/v1   (gpt-oss-20b on vLLM)
              LLM_API_KEY=<endpoint key>, LLM_AZUREML_DEPLOYMENT=<deployment>, LLM_REASONING_EFFORT=low
    OpenRouter, vLLM, LM Studio, Gemini's OpenAI endpoint … same idea

Tool calling has two modes:
  native    the OpenAI `tools` parameter (needs server-side support, e.g. vLLM --enable-auto-tool-choice)
  prompted  tool schemas go into the system prompt and the model answers with a ```tool_call``` JSON block,
            which is parsed back into a tool_use block. Works on any chat model.
  auto      (default) native first; if the server rejects tool calling, switch to prompted for good.

Nothing else in the harness changes: guardrails, role-scoped tools, confirmation and budgets are all
enforced in code, so they hold whichever model is plugged in.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import uuid
from types import SimpleNamespace
from typing import Any

import httpx

log = logging.getLogger("agent.llm")

_TOOLS_UNSUPPORTED = re.compile(
    r"tool[_ ]choice|enable-auto-tool-choice|tool-call-parser|does not support tools|tools? (?:are|is) not supported|"
    r"unsupported.{0,40}tool|unrecognized.{0,20}tools|extra inputs are not permitted.{0,80}tool",
    re.I | re.S,
)
_TOOL_FENCE = re.compile(r"```(?:tool_call|json)?\s*(\{.*?\})\s*```", re.S)


class LLMError(Exception):
    pass


# ─────────────────────────── Anthropic shape → OpenAI shape ───────────────────────────
def to_openai_messages(system: str | None, messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = [{"role": "system", "content": system}] if system else []
    for m in messages:
        content = m["content"]
        if isinstance(content, str):
            out.append({"role": m["role"], "content": content})
            continue
        if m["role"] == "assistant":
            text = "".join(b["text"] for b in content if b["type"] == "text")
            calls = [
                {"id": b["id"], "type": "function", "function": {"name": b["name"], "arguments": json.dumps(b["input"])}}
                for b in content if b["type"] == "tool_use"
            ]
            msg: dict[str, Any] = {"role": "assistant", "content": text or None}
            if calls:
                msg["tool_calls"] = calls
            out.append(msg)
            continue
        texts = []
        for b in content:  # user turn: tool results (+ optional text)
            if b["type"] == "tool_result":
                body = b["content"] if isinstance(b["content"], str) else json.dumps(b["content"])
                out.append({"role": "tool", "tool_call_id": b["tool_use_id"], "content": ("ERROR: " + body) if b.get("is_error") else body})
            elif b["type"] == "text":
                texts.append(b["text"])
        if texts:
            out.append({"role": "user", "content": "\n".join(texts)})
    return out


def to_openai_tools(tools: list[dict[str, Any]] | None) -> list[dict[str, Any]]:
    return [
        {"type": "function", "function": {"name": t["name"], "description": t["description"], "parameters": t["input_schema"]}}
        for t in tools or []
    ]


# ─────────────────────────── OpenAI shape → Anthropic shape ───────────────────────────
_THINK = re.compile(r"<think>.*?(?:</think>|$)", re.S | re.I)


def content_text(content: Any) -> str:
    """Servers differ: content may be a string, a list of parts ([{"type": "text", "text": ...}]) or null.
    Reasoning models (DeepSeek, gpt-oss) may also inline their thinking in <think>…</think> — never show that."""
    if content is None:
        return ""
    if isinstance(content, list):
        content = "".join(
            p.get("text", "") if isinstance(p, dict) and p.get("type", "text") in ("text", "output_text") else (p if isinstance(p, str) else "")
            for p in content
        )
    elif not isinstance(content, str):
        content = str(content)
    return _THINK.sub("", content).strip()


def from_openai(data: dict[str, Any]) -> SimpleNamespace:
    choice = data["choices"][0]
    msg = choice["message"]
    blocks = []
    text = content_text(msg.get("content"))
    if text:
        blocks.append(SimpleNamespace(type="text", text=text))
    elif choice.get("finish_reason") == "length" and (msg.get("reasoning_content") or msg.get("reasoning")) and not msg.get("tool_calls"):
        # reasoning models (gpt-oss) can spend the whole token budget thinking
        blocks.append(SimpleNamespace(type="text", text="I ran out of room to finish that answer. Please ask again, or ask a narrower question."))
    for tc in msg.get("tool_calls") or []:
        raw = tc["function"].get("arguments") or "{}"
        try:
            args = json.loads(raw)
        except json.JSONDecodeError:
            args = {"_unparseable_arguments": raw}  # fails pydantic validation → model gets an error and retries
        blocks.append(SimpleNamespace(type="tool_use", id=tc["id"], name=tc["function"]["name"], input=args if isinstance(args, dict) else {}))
    if any(b.type == "tool_use" for b in blocks):
        stop = "tool_use"
    elif choice.get("finish_reason") == "length":
        stop = "max_tokens"
    else:
        stop = "end_turn"
    usage = data.get("usage") or {}
    return SimpleNamespace(
        content=blocks,
        stop_reason=stop,
        usage=SimpleNamespace(input_tokens=usage.get("prompt_tokens", 0), output_tokens=usage.get("completion_tokens", 0)),
    )


# ─────────────────────────── prompted tool calling (no server-side tool support) ───────────────────────────
TOOL_PROTOCOL = """You can use tools. To call a tool, reply with ONLY this block and nothing else:
```tool_call
{"name": "<tool name>", "arguments": { ... }}
```
Call one tool at a time. Its result comes back in a <tool_result> message. Never invent tool results.
When you have what you need, answer the user normally, with no tool_call block.
Available tools (arguments follow the JSON Schema):
"""


def to_prompted_messages(system: str | None, messages: list[dict[str, Any]], tools: list[dict[str, Any]]) -> list[dict[str, Any]]:
    catalogue = json.dumps([{"name": t["name"], "description": t["description"], "parameters": t["input_schema"]} for t in tools], indent=1)
    sys_text = (system + "\n\n" if system else "") + f"<tool_protocol>\n{TOOL_PROTOCOL}{catalogue}\n</tool_protocol>"
    out: list[dict[str, Any]] = [{"role": "system", "content": sys_text}]
    for m in messages:
        content = m["content"]
        if isinstance(content, str):
            out.append({"role": m["role"], "content": content})
            continue
        if m["role"] == "assistant":
            parts = [b["text"] for b in content if b["type"] == "text" and b["text"].strip()]
            parts += [f'```tool_call\n{json.dumps({"name": b["name"], "arguments": b["input"]})}\n```' for b in content if b["type"] == "tool_use"]
            out.append({"role": "assistant", "content": "\n".join(parts)})
            continue
        parts = []
        for b in content:
            if b["type"] == "tool_result":
                body = b["content"] if isinstance(b["content"], str) else json.dumps(b["content"])
                parts.append(f'<tool_result id="{b["tool_use_id"]}" error="{str(bool(b.get("is_error"))).lower()}">\n{body}\n</tool_result>')
            elif b["type"] == "text":
                parts.append(b["text"])
        out.append({"role": "user", "content": "\n".join(parts)})
    return out


def parse_prompted(data: dict[str, Any], tool_names: set[str]) -> SimpleNamespace:
    """Turn ```tool_call``` blocks in plain text back into Anthropic-shaped tool_use blocks."""
    resp = from_openai(data)
    text = "".join(b.text for b in resp.content if b.type == "text")
    calls, leftover = [], text
    candidates = [(m.group(0), m.group(1)) for m in _TOOL_FENCE.finditer(text)]
    if not candidates and text.strip().startswith("{") and text.strip().endswith("}"):
        candidates = [(text, text.strip())]
    for whole, raw in candidates:
        try:
            obj = json.loads(raw)
        except json.JSONDecodeError:
            continue
        if isinstance(obj, dict) and obj.get("name") in tool_names:
            args = obj.get("arguments", obj.get("input", {}))
            calls.append(SimpleNamespace(type="tool_use", id=f"call_{uuid.uuid4().hex[:12]}", name=obj["name"], input=args if isinstance(args, dict) else {}))
            leftover = leftover.replace(whole, "")
    if not calls:
        return resp
    blocks = ([SimpleNamespace(type="text", text=leftover.strip())] if leftover.strip() else []) + calls
    return SimpleNamespace(content=blocks, stop_reason="tool_use", usage=resp.usage)


class OpenAICompatClient:
    """Duck-types `anthropic.AsyncAnthropic().messages.create(...)` for OpenAI-compatible servers."""

    def __init__(self, base_url: str, api_key: str, *, timeout: float = 60, max_retries: int = 3,
                 transport: httpx.AsyncBaseTransport | None = None, extra_headers: dict[str, str] | None = None,
                 reasoning_effort: str = "", tool_mode: str = "native"):
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key or "none"
        self.timeout = timeout
        self.max_retries = max_retries
        self.transport = transport
        self.extra_headers = {k: v for k, v in (extra_headers or {}).items() if v}
        self.reasoning_effort = reasoning_effort
        self.tool_mode = tool_mode if tool_mode in ("native", "prompted", "auto") else "auto"
        self.messages = self  # so the harness can call client.messages.create(...)

    async def create(self, *, model: str, max_tokens: int, messages: list, system: str | None = None, tools: list | None = None, **_: Any) -> SimpleNamespace:
        prompted = bool(tools) and self.tool_mode == "prompted"
        if prompted:
            body: dict[str, Any] = {"model": model, "max_tokens": max_tokens, "messages": to_prompted_messages(system, messages, tools)}
        else:
            body = {"model": model, "max_tokens": max_tokens, "messages": to_openai_messages(system, messages)}
            if tools:
                body["tools"] = to_openai_tools(tools)
                body["tool_choice"] = "auto"
        if not model:
            body.pop("model")  # single-model endpoints (Azure ML) accept an empty model
        if self.reasoning_effort:
            body["reasoning_effort"] = self.reasoning_effort
        headers = {"authorization": f"Bearer {self.api_key}", **self.extra_headers}
        async with httpx.AsyncClient(base_url=self.base_url, timeout=self.timeout, transport=self.transport) as client:
            for attempt in range(self.max_retries + 1):
                r = await client.post("/chat/completions", json=body, headers=headers)
                if r.status_code == 200:
                    if prompted:
                        return parse_prompted(r.json(), {t["name"] for t in tools})
                    if tools and self.tool_mode == "auto":
                        self.tool_mode = "native"  # server handled tools: lock in
                    return from_openai(r.json())
                if r.status_code in (400, 422) and "reasoning_effort" in body and "reasoning" in r.text.lower():
                    log.warning("server rejected reasoning_effort; continuing without it")
                    body.pop("reasoning_effort")
                    self.reasoning_effort = ""
                    continue
                if tools and not prompted and self.tool_mode == "auto" and r.status_code in (400, 404, 422, 500) and _TOOLS_UNSUPPORTED.search(r.text):
                    log.warning("server has no native tool calling (%s); switching to prompted tool mode", r.status_code)
                    self.tool_mode = "prompted"
                    return await self.create(model=model, max_tokens=max_tokens, messages=messages, system=system, tools=tools)
                # 429 = free-tier rate limit; tool_use_failed = model produced a malformed tool call (Groq)
                retryable = r.status_code in (429, 500, 502, 503) or (r.status_code == 400 and "tool_use_failed" in r.text)
                if not retryable or attempt == self.max_retries:
                    raise LLMError(f"{r.status_code}: {r.text[:300]}")
                try:
                    wait = float(r.headers.get("retry-after", 2 ** attempt))
                except ValueError:
                    wait = 2 ** attempt
                log.warning("llm %s, retrying in %.1fs (attempt %d/%d)", r.status_code, wait, attempt + 1, self.max_retries)
                await asyncio.sleep(min(wait, 20))
        raise LLMError("unreachable")
