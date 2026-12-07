"""agent-service — HTTP surface for the AI agent (Model + Harness).

POST /agent/chat                     one conversational turn
POST /agent/actions/{id}/confirm     human-in-the-loop approval of a WRITE tool call
POST /agent/actions/{id}/reject
GET  /agent/sessions/{id}            transcript
POST /agent/knowledge/reindex        (ADMIN) rebuild RAG index (knowledge/*.md + document-service PDFs)
POST /agent/claims/{id}/assess       AI claim check now (admin: full result; claimant: missing documents only)
GET  /agent/llm/validate?live=       (ADMIN) validate the LLM endpoint, key, deployment, JSON output
GET  /agent/audit                    (ADMIN) AI record-access & prompt-validation audit trail

Background tasks (lifespan):
  • RabbitMQ consumer for `document.published` → index the PDF (rag/documents.py)
  • one-off backfill of documents published before this service's queue existed
  • `fraud.scored` / claim evidence → AI claim assessment (app/claims.py) → `claim.assessed`
  • `customer.kyc_submitted` → AI KYC verification (app/kyc.py) → `kyc.assessed`
"""
from __future__ import annotations

import asyncio
import logging
import os
from contextlib import asynccontextmanager
from typing import Optional

from fastapi import Depends, FastAPI, HTTPException
from pydantic import BaseModel, Field

from harness.context import ContextBuilder
from harness.guardrails import Guardrails
from harness.loop import AgentHarness
from harness.memory import SessionStore
from harness.tools import Gateway, ToolRegistry, build_tools
from app.claims import ClaimAssessor, check_access
from app.kyc import KycVerifier
from app.coverage import coverage_with_clauses
from app.quotes import explain_quote
from app.llm_check import validate as validate_llm, validate_config
from harness.access import AccessAudit
from harness.tools import ToolError
from rag.documents import DocumentIndexer
from rag.embeddings import get_embedder
from rag.store import build_store, ingest_dir

from .auth import Principal, current_principal
from .config import settings

logging.basicConfig(level=logging.INFO, format='{"ts":"%(asctime)s","level":"%(levelname)s","logger":"%(name)s","msg":"%(message)s"}')
log = logging.getLogger("agent")

state: dict = {}


def llm_extra_headers(base_url: str, api_key: str, azureml_deployment: str) -> dict[str, str]:
    """Provider-specific headers on top of `Authorization: Bearer <key>`:
    - Azure OpenAI / Foundry (GPT-4.1, GPT-5.x …): also send `api-key`, the header Azure documents for key auth
    - Azure ML managed online endpoint (gpt-oss): `azureml-model-deployment` pins the deployment
    """
    headers = {"azureml-model-deployment": azureml_deployment}
    if any(h in base_url for h in (".openai.azure.com", ".cognitiveservices.azure.com", ".services.ai.azure.com")):
        headers["api-key"] = api_key
    return headers


def make_llm_client():
    """Pick the model behind the harness. Returns None when nothing is configured (agent replies gracefully)."""
    if settings.llm_provider == "openai":
        if not settings.llm_base_url:
            log.warning("LLM_PROVIDER=openai but LLM_BASE_URL is empty — agent disabled")
            return None
        from harness.llm import OpenAICompatClient

        return OpenAICompatClient(
            settings.llm_base_url, settings.llm_api_key, timeout=settings.llm_timeout_s,
            extra_headers=llm_extra_headers(settings.llm_base_url, settings.llm_api_key, settings.llm_azureml_deployment),
            reasoning_effort=settings.llm_reasoning_effort, tool_mode=settings.llm_tool_mode,
        )
    if settings.anthropic_api_key:
        import anthropic

        return anthropic.AsyncAnthropic(api_key=settings.anthropic_api_key, max_retries=2, timeout=60)
    return None


def build_harness(client=None, store=None, gateway: Gateway | None = None, memory: SessionStore | None = None) -> AgentHarness:
    store = store or build_store(settings.qdrant_url, settings.qdrant_collection, get_embedder(settings.embeddings_provider))
    # Upserts are idempotent (stable ids), so always refresh the markdown corpus on boot.
    log.info("indexed %d knowledge chunks", ingest_dir(store, settings.knowledge_dir))

    def retrieve(q: str, k: int, owner_id: str | None = None, include_public: bool = True) -> list[dict]:
        try:
            return store.search(q, k, owner_id, include_public)
        except Exception:
            log.warning("retrieval failed", exc_info=True)
            return []

    def knowledge_tool(q: str, owner_id: str | None = None, include_public: bool = True) -> list[dict]:
        return [{"source": h["source"], "section": h["heading"], "text": h["text"][:1500]}
                for h in retrieve(q, settings.rag_top_k, owner_id, include_public)]

    if client is None:
        client = make_llm_client()

    state["store"] = store
    return AgentHarness(
        settings=settings,
        client=client,
        registry=ToolRegistry(build_tools(knowledge_tool)),
        memory=memory or SessionStore(settings.session_db_path),
        context=ContextBuilder(settings.prompts_dir, retrieve, settings.context_char_budget, settings.rag_top_k, settings.rag_min_score),
        guard=Guardrails(settings.max_user_message_chars),
        gateway=gateway or Gateway(settings.gateway_url, settings.tool_timeout_s),
    )


async def _backfill(indexer: DocumentIndexer) -> None:
    for attempt in range(30):  # the gateway / document-service may still be starting
        try:
            n = await indexer.backfill()
            log.info("document backfill complete: %d new chunks", n)
            return
        except Exception as exc:
            log.info("document backfill waiting for document-service (%s)", exc)
            await asyncio.sleep(10)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    harness = state["harness"] = build_harness()
    indexer = state["indexer"] = DocumentIndexer(state["store"], harness.gateway)
    publisher = None
    if settings.rabbitmq_url:
        from .events import Publisher

        publisher = Publisher(settings.rabbitmq_url)

    async def publish(type_: str, data: dict, correlation_id: str | None = None):
        if publisher is not None:
            await publisher.publish(type_, data, correlation_id)

    assessor = state["assessor"] = ClaimAssessor(harness.gateway, state["store"], harness.client, settings.model, publish,
                                                 max_tokens=max(settings.max_output_tokens, 2000),
                                                 debounce_s=float(os.getenv("CLAIM_ASSESS_DEBOUNCE_S", "8")))

    audit = state["audit"] = AccessAudit(harness.memory)
    kyc = state["kyc"] = KycVerifier(harness.gateway, harness.client, settings.model, publish, audit=audit, store=state["store"])

    async def on_event(evt: dict) -> None:
        if evt.get("type") == "document.published":
            await indexer.handle_event(evt)
        if evt.get("type") == "customer.kyc_submitted":
            await kyc.handle_event(evt)
            return
        await assessor.handle_event(evt)

    tasks = []
    if settings.rabbitmq_url:
        from .events import consume

        tasks.append(asyncio.create_task(consume(settings.rabbitmq_url, ["document.published", "fraud.scored", "customer.kyc_submitted"], on_event)))
        if settings.document_backfill:
            tasks.append(asyncio.create_task(_backfill(indexer)))
    log.info("agent ready provider=%s model=%s tool_mode=%s", settings.llm_provider, settings.model, settings.llm_tool_mode)
    yield
    for t in tasks:
        t.cancel()
    if publisher is not None:
        await publisher.close()


app = FastAPI(title="InsureFlow Agent Service", version="1.0.0", lifespan=lifespan)


class ChatIn(BaseModel):
    message: str = Field(..., min_length=1, max_length=8000)
    session_id: Optional[str] = None


@app.get("/health")
async def health():
    h = state.get("harness")
    return {"status": "ok", "service": "agent-service", "provider": settings.llm_provider, "model": settings.model,
            "llm_configured": bool(h and h.client is not None),
            "tool_mode": getattr(h.client, "tool_mode", "native") if h and h.client else None,
            "knowledge_chunks": state["store"].count() if "store" in state else 0,
            "llm_config": {c["code"]: c["status"] for c in validate_config(settings)}}


def require_admin(p: Principal) -> None:
    if p.role != "ADMIN":
        raise HTTPException(403, "Admins only")


class CoverageIn(BaseModel):
    claimType: str = Field(..., max_length=40)
    incidentDate: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")
    amount: float = Field(..., gt=0)
    cause: str = Field("OTHER", pattern=r"^(ACCIDENT|ILLNESS|OTHER)$")
    condition: Optional[str] = Field(None, max_length=300)
    preExisting: bool = False


@app.post("/agent/policies/{policy_id}/coverage")
async def coverage(policy_id: str, body: CoverageIn, p: Principal = Depends(current_principal)):
    """Coverage validation + the governing policy-wording clauses (RAG) + a plain explanation."""
    h = state["harness"]
    try:
        return await coverage_with_clauses(h.gateway, state["store"], p, policy_id, body.model_dump(exclude_none=True), h.client, settings.model)
    except ToolError as exc:
        code = int(str(exc)[:3]) if str(exc)[:3].isdigit() else 502
        raise HTTPException(code if code in (400, 403, 404, 409, 422) else 502, str(exc)[5:] or "Coverage check failed") from exc


@app.post("/agent/quotes/{quote_id}/explain")
async def quote_explain(quote_id: str, p: Principal = Depends(current_principal)):
    """Plain-language explanation of a quote, grounded in the product's policy wording (the price comes from quote-service)."""
    h = state["harness"]
    try:
        return await explain_quote(h.gateway, state["store"], p, quote_id, h.client, settings.model)
    except ToolError as exc:
        code = int(str(exc)[:3]) if str(exc)[:3].isdigit() else 502
        raise HTTPException(code if code in (403, 404, 410) else 502, "Quote not found" if code in (403, 404) else "Could not explain the quote") from exc


@app.get("/agent/llm/validate")
async def llm_validate(live: bool = False, p: Principal = Depends(current_principal)):
    """Config checks always; `live=true` also sends three tiny requests to the deployment."""
    require_admin(p)
    h = state.get("harness")
    return await validate_llm(settings, h.client if h else None, live=live)


@app.get("/agent/audit")
async def audit_trail(limit: int = 100, outcome: Optional[str] = None, p: Principal = Depends(current_principal)):
    require_admin(p)
    return {"items": state["harness"].memory.list_audit(limit, outcome)}


@app.post("/agent/chat")
async def chat(body: ChatIn, p: Principal = Depends(current_principal)):
    try:
        res = await state["harness"].run(p, body.session_id, body.message)
    except PermissionError as exc:
        raise HTTPException(403, str(exc)) from exc
    return res.__dict__


@app.post("/agent/claims/{claim_id}/assess")
async def assess_claim(claim_id: str, p: Principal = Depends(current_principal)):
    """Run the AI claim assessment now. Admins get the full recommendation; the claimant only gets the
    document check (missing documents + questions) — never the recommendation or fraud signals."""
    try:
        await check_access(state["harness"].gateway, p, claim_id)  # claims-service: owner or admin
    except ToolError as exc:
        raise HTTPException(404 if "404" in str(exc) or "403" in str(exc) else 502, "Claim not found") from exc
    result = await state["assessor"].assess(claim_id, force=True)
    if result is None:
        raise HTTPException(409, "This claim has already been decided")
    if p.role == "ADMIN":
        return result
    return {"claimId": claim_id, "missingDocuments": result["missingDocuments"],
            "questionsForCustomer": result["questionsForCustomer"], "assessedAt": result["assessedAt"]}


@app.post("/agent/actions/{action_id}/confirm")
async def confirm(action_id: str, p: Principal = Depends(current_principal)):
    try:
        return await state["harness"].confirm_action(p, action_id, approve=True)
    except PermissionError as exc:
        raise HTTPException(404, str(exc)) from exc


@app.post("/agent/actions/{action_id}/reject")
async def reject(action_id: str, p: Principal = Depends(current_principal)):
    try:
        return await state["harness"].confirm_action(p, action_id, approve=False)
    except PermissionError as exc:
        raise HTTPException(404, str(exc)) from exc


@app.get("/agent/sessions/{session_id}")
async def session(session_id: str, p: Principal = Depends(current_principal)):
    mem: SessionStore = state["harness"].memory
    s = mem.get(session_id)
    if not s or s.user_id != p.id:
        raise HTTPException(404, "Session not found")
    return {"id": s.id, "summary": s.summary, "messages": mem.transcript(session_id)}


@app.post("/agent/knowledge/reindex")
async def reindex(p: Principal = Depends(current_principal)):
    if p.role != "ADMIN":
        raise HTTPException(403, "Admin only")
    chunks = ingest_dir(state["store"], settings.knowledge_dir)
    docs = await state["indexer"].backfill() if "indexer" in state else 0
    return {"indexed_chunks": chunks, "document_chunks": docs}
