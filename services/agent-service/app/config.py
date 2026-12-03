"""All tunables of the harness live here so they can be changed per-environment without code edits."""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def _int(name: str, default: int) -> int:
    return int(os.getenv(name, default))


@dataclass(frozen=True)
class Settings:
    # identity / auth
    jwt_secret: str = field(default_factory=lambda: os.getenv("JWT_SECRET", "dev-only-change-me-32-chars-minimum!!"))
    jwt_issuer: str = "insure-auth"

    # model — LLM_PROVIDER=anthropic (Claude) | openai (any OpenAI-compatible server: Groq, Ollama, OpenRouter…)
    llm_provider: str = field(default_factory=lambda: os.getenv("LLM_PROVIDER", "anthropic").lower())
    anthropic_api_key: str = field(default_factory=lambda: os.getenv("ANTHROPIC_API_KEY", ""))
    llm_base_url: str = field(default_factory=lambda: os.getenv("LLM_BASE_URL", ""))
    llm_api_key: str = field(default_factory=lambda: os.getenv("LLM_API_KEY", ""))
    llm_timeout_s: float = field(default_factory=lambda: float(os.getenv("LLM_TIMEOUT_S", "60")))  # raise for local CPU models
    # Azure ML managed online endpoint (e.g. gpt-oss-20b from azureml://registries/azureml-openai-oss/...):
    # pins traffic to one deployment via the `azureml-model-deployment` header. Empty = no header.
    llm_azureml_deployment: str = field(default_factory=lambda: os.getenv("LLM_AZUREML_DEPLOYMENT", ""))
    # gpt-oss / o-series reasoning models: low | medium | high. Empty = don't send.
    llm_reasoning_effort: str = field(default_factory=lambda: os.getenv("LLM_REASONING_EFFORT", ""))
    # native = OpenAI `tools` param · prompted = tools described in the prompt, calls parsed from text ·
    # auto = try native, switch to prompted if the server says it can't do tool calling
    llm_tool_mode: str = field(default_factory=lambda: os.getenv("LLM_TOOL_MODE", "auto").lower())
    model: str = field(default_factory=lambda: (
        os.getenv("LLM_MODEL") or "llama-3.3-70b-versatile"
        if os.getenv("LLM_PROVIDER", "anthropic").lower() == "openai"
        else os.getenv("ANTHROPIC_MODEL", "claude-sonnet-5-5")
    ))
    max_output_tokens: int = field(default_factory=lambda: _int("AGENT_MAX_OUTPUT_TOKENS", 1500))

    # harness budgets (guard against runaway loops and cost)
    max_steps: int = field(default_factory=lambda: _int("AGENT_MAX_STEPS", 8))
    max_tool_calls_per_turn: int = field(default_factory=lambda: _int("AGENT_MAX_TOOL_CALLS", 10))
    tool_timeout_s: float = 10.0
    tool_result_char_limit: int = 6000
    max_user_message_chars: int = 4000

    # context engineering
    context_char_budget: int = field(default_factory=lambda: _int("AGENT_CONTEXT_CHAR_BUDGET", 24000))
    history_turns: int = 6  # verbatim turns kept; older ones are compacted into a summary
    compact_after_messages: int = 16
    rag_top_k: int = 4
    rag_min_score: float = 0.25

    # high-risk thresholds
    claim_approval_dual_control_inr: float = 200_000  # admin approvals above this are flagged for a second reviewer

    # infra
    gateway_url: str = field(default_factory=lambda: os.getenv("GATEWAY_URL", "http://localhost:8080/api"))
    qdrant_url: str = field(default_factory=lambda: os.getenv("QDRANT_URL", ""))
    qdrant_collection: str = "insurance_knowledge_v2"  # v2: chunks carry visibility/owner_id for per-customer filtering
    rabbitmq_url: str = field(default_factory=lambda: os.getenv("RABBITMQ_URL", ""))  # empty = no event consumer (tests)
    document_backfill: bool = field(default_factory=lambda: os.getenv("DOCUMENT_BACKFILL", "true").lower() == "true")
    embeddings_provider: str = field(default_factory=lambda: os.getenv("EMBEDDINGS_PROVIDER", "fastembed"))
    session_db_path: str = field(default_factory=lambda: os.getenv("SESSION_DB_PATH", str(ROOT / "agent_sessions.db")))
    prompts_dir: Path = ROOT / "prompts"
    knowledge_dir: Path = ROOT / "knowledge"


settings = Settings()
