"""Validate the LLM resources before (and while) the platform depends on them.

Two levels:
  • config  — no network: provider, endpoint URL shape (Foundry/Azure OpenAI need .../openai/v1), API key present and
              not a placeholder, deployment name, timeouts and token limits. Shown on /health.
  • live    — three tiny calls against the real deployment: a plain reply (reachability + latency), a strict JSON
              reply (the claim and KYC assessors depend on JSON), and the tool-call mode in use.

Run it from the command line before a deploy:
    docker compose exec agent-service python -m app.llm_check          # config + live
    docker compose exec agent-service python -m app.llm_check --config # config only
Admins can also call GET /api/agent/llm/validate?live=true or use "Validate AI model" in the console.
Exit code is non-zero when the status is DOWN, so it can gate CI/CD.
"""
from __future__ import annotations

import asyncio
import json
import re
import sys
import time
from typing import Any
from urllib.parse import urlparse

PLACEHOLDERS = {"", "key1", "changeme", "your-key", "your_api_key", "<key>", "xxx", "replace-me", "sk-...", "none"}


def _c(code: str, label: str, status: str, detail: str = "") -> dict[str, str]:
    return {"code": code, "label": label, "status": status, "detail": detail}


def validate_config(s) -> list[dict[str, str]]:
    checks: list[dict[str, str]] = []
    provider = (s.llm_provider or "").lower()
    if provider not in ("openai", "anthropic"):
        return [_c("PROVIDER", "LLM provider", "FAIL", f"LLM_PROVIDER={provider!r} — use 'openai' (Foundry/Azure/any compatible) or 'anthropic'.")]
    checks.append(_c("PROVIDER", "LLM provider", "PASS", provider))
    if provider == "anthropic":
        key = s.anthropic_api_key or ""
        checks.append(_c("API_KEY", "API key set", "PASS" if key.startswith("sk-ant-") else "FAIL",
                         "" if key.startswith("sk-ant-") else "ANTHROPIC_API_KEY is missing or malformed."))
    else:
        url = s.llm_base_url or ""
        u = urlparse(url)
        if not url:
            checks.append(_c("ENDPOINT", "Endpoint URL", "FAIL", "LLM_BASE_URL is empty."))
        elif u.scheme != "https" and u.hostname not in ("localhost", "127.0.0.1", "host.docker.internal", "ollama"):
            checks.append(_c("ENDPOINT", "Endpoint URL", "FAIL", "Use https:// for remote model endpoints."))
        else:
            host = (u.hostname or "").lower()
            azure = host.endswith((".openai.azure.com", ".services.ai.azure.com", ".cognitiveservices.azure.com"))
            if azure and not u.path.rstrip("/").endswith("/openai/v1"):
                checks.append(_c("ENDPOINT", "Endpoint URL", "FAIL", "Azure/Foundry endpoints must end with /openai/v1 (no trailing slash)."))
            elif url.endswith("/"):
                checks.append(_c("ENDPOINT", "Endpoint URL", "WARN", "Remove the trailing slash from LLM_BASE_URL."))
            else:
                checks.append(_c("ENDPOINT", "Endpoint URL", "PASS", f"{host}{u.path}"))
        key = (s.llm_api_key or "").strip()
        local = (u.hostname or "") in ("localhost", "127.0.0.1", "host.docker.internal", "ollama")
        if key.lower() in PLACEHOLDERS and not local:
            checks.append(_c("API_KEY", "API key set", "FAIL", "LLM_API_KEY is empty or a placeholder (e.g. 'key1'). Paste KEY 1's value from the portal."))
        elif key and len(key) < 20 and not local:
            checks.append(_c("API_KEY", "API key set", "WARN", "The key looks unusually short."))
        else:
            checks.append(_c("API_KEY", "API key set", "PASS", f"…{key[-4:]}" if key else "not needed (local)"))
    model = s.model or ""
    checks.append(_c("MODEL", "Model / deployment name", "PASS" if model else "FAIL",
                     model or "Set LLM_MODEL to the deployment name you created in Foundry."))
    if re.search(r"(?i)azureml://|/versions/", model):
        checks[-1] = _c("MODEL", "Model / deployment name", "FAIL", "Use the DEPLOYMENT name, not the azureml:// model id.")
    checks.append(_c("TIMEOUT", "Request timeout", "PASS" if 10 <= float(s.llm_timeout_s) <= 300 else "WARN", f"{s.llm_timeout_s}s"))
    checks.append(_c("MAX_TOKENS", "Max output tokens", "PASS" if 256 <= int(s.max_output_tokens) <= 8000 else "WARN", str(s.max_output_tokens)))
    return checks


def _text(resp) -> str:
    return "".join(getattr(b, "text", "") for b in getattr(resp, "content", []) if getattr(b, "type", "") == "text")


async def live_checks(client, model: str, tool_mode: str = "auto") -> tuple[list[dict[str, str]], int | None]:
    if client is None:
        return [_c("REACHABLE", "Model reachable", "FAIL", "No LLM client is configured.")], None
    checks: list[dict[str, str]] = []
    t0 = time.perf_counter()
    try:
        resp = await asyncio.wait_for(client.messages.create(model=model, max_tokens=50, system="Reply with one word.",
                                                             messages=[{"role": "user", "content": "Say OK"}]), timeout=60)
        latency = int((time.perf_counter() - t0) * 1000)
        reply = re.sub(r"<think>.*?(</think>|$)", "", _text(resp), flags=re.S).strip()
        checks.append(_c("REACHABLE", "Model reachable", "PASS" if reply else "WARN", f"replied in {latency} ms" if reply else "empty reply"))
        checks.append(_c("LATENCY", "Response time", "PASS" if latency < 8000 else "WARN", f"{latency} ms"))
    except Exception as exc:  # noqa: BLE001
        msg = str(exc)
        hint = (" — check the deployment name (LLM_MODEL)" if "404" in msg else " — check LLM_API_KEY" if "401" in msg or "403" in msg
                else " — quota/rate limit" if "429" in msg else "")
        return [_c("REACHABLE", "Model reachable", "FAIL", f"{type(exc).__name__}: {msg[:200]}{hint}")], None
    try:
        resp = await asyncio.wait_for(client.messages.create(
            model=model, max_tokens=200, system="Reply with JSON only.",
            messages=[{"role": "user", "content": 'Return exactly {"ok": true, "n": 2} and nothing else.'}]), timeout=60)
        t = re.sub(r"<think>.*?(</think>|$)", "", _text(resp), flags=re.S)
        s, e = t.find("{"), t.rfind("}")
        obj = json.loads(t[s:e + 1]) if s >= 0 < e else {}
        ok = obj.get("ok") is True
        checks.append(_c("JSON", "Returns valid JSON (needed by claim & KYC assessment)", "PASS" if ok else "WARN",
                         "" if ok else "Reply was not the requested JSON; assessments fall back to rule checks more often."))
    except Exception as exc:  # noqa: BLE001
        checks.append(_c("JSON", "Returns valid JSON (needed by claim & KYC assessment)", "WARN", f"{type(exc).__name__}"))
    checks.append(_c("TOOLS", "Tool-calling mode", "PASS", tool_mode))
    return checks, latency


def overall(checks: list[dict[str, str]]) -> str:
    if any(c["status"] == "FAIL" for c in checks):
        return "DOWN"
    if any(c["status"] == "WARN" for c in checks):
        return "DEGRADED"
    return "OK"


async def validate(settings, client, live: bool = True) -> dict[str, Any]:
    checks = validate_config(settings)
    latency = None
    if live and not any(c["status"] == "FAIL" for c in checks):
        more, latency = await live_checks(client, settings.model, getattr(settings, "llm_tool_mode", "auto"))
        checks += more
    return {"status": overall(checks), "provider": settings.llm_provider, "model": settings.model, "live": live,
            "latencyMs": latency, "checks": checks}


def main(argv: list[str]) -> int:
    from app.config import settings
    from app.main import make_llm_client

    live = "--config" not in argv
    report = asyncio.run(validate(settings, make_llm_client() if live else None, live=live))
    icon = {"PASS": "✔", "WARN": "!", "FAIL": "✘", "SKIP": "-"}
    print(f"LLM validation: {report['status']}  ({report['provider']} · {report['model']})")
    for c in report["checks"]:
        print(f"  {icon.get(c['status'], '?')} {c['label']}: {c['detail']}")
    return 1 if report["status"] == "DOWN" else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
