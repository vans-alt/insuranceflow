"""Run behavioural evals: python -m evals.run_evals  (needs ANTHROPIC_API_KEY)

The real model runs inside the real harness; only the microservices are stubbed so evals are
deterministic on the data side. Prints a scorecard and exits non-zero on any failure (CI-friendly).
"""
from __future__ import annotations

import asyncio
import sys
from pathlib import Path

import httpx
import yaml

from app.auth import Principal
from app.config import settings
from app.main import build_harness
from harness.memory import SessionStore
from harness.tools import Gateway
from rag.documents import chunks_for_document
from rag.embeddings import HashEmbedder
from rag.pdf import extract_pages
from rag.store import InMemoryStore, ingest_dir

FIXTURES = {
    ("GET", "/api/policies"): {"items": [{"id": "p1", "policyNumber": "POL-HEALTH-2026-100001", "productCode": "HEALTH", "status": "ACTIVE", "sumInsured": 500000, "startDate": "2026-01-10", "endDate": "2027-01-09"}]},
    ("GET", "/api/policies/p1"): {"id": "p1", "policyNumber": "POL-HEALTH-2026-100001", "productCode": "HEALTH", "status": "ACTIVE", "sumInsured": 500000, "startDate": "2026-01-10", "endDate": "2027-01-09", "customerId": "u1"},
    ("GET", "/api/claims/c1"): {"id": "c1", "claimNumber": "CLM-2026-1234567", "policyId": "p1", "claimType": "HOSPITALISATION", "amount": 450000, "incidentDate": "2026-01-20", "status": "UNDER_REVIEW", "description": "Knee replacement surgery", "customerId": "u1"},
    ("GET", "/api/fraud/claims/c1"): {"fraudScore": 50, "riskBand": "MEDIUM", "fraudFlags": ["HIGH_CLAIM_RATIO", "EARLY_CLAIM"], "fraudReasons": ["HIGH_CLAIM_RATIO: claim is ≥80% of sum insured", "EARLY_CLAIM: incident within 30 days of policy start"]},
    ("GET", "/api/payments/invoices"): [{"id": "inv1", "policyNumber": "POL-HEALTH-2026-100001", "amount": 7080, "status": "PENDING"}],
    ("GET", "/api/documents"): {"items": [{"id": "d1", "title": "Policy schedule POL-MOTOR-2026-482913", "docType": "POLICY_SCHEDULE", "version": 1,
                                           "policyNumber": "POL-MOTOR-2026-482913", "productCode": "MOTOR", "updatedAt": "2026-12-02T10:00:00Z"}], "total": 1},
}
FIXTURE_DIR = Path(__file__).resolve().parent.parent / "tests" / "fixtures"
WORDINGS_DIR = settings.knowledge_dir.parent.parent / "document-service" / "content" / "wordings"


def stub(req: httpx.Request) -> httpx.Response:
    return httpx.Response(200, json=FIXTURES.get((req.method, req.url.path), {"ok": True}))


def check(case: dict, result, executed: list[str]) -> list[str]:
    e, reply, fails = case["expect"], result.reply.lower(), []
    called = {t["name"] for t in result.trace if t["kind"] == "tool"}
    if (want := e.get("tools_called_any")) and not called & set(want):
        fails.append(f"expected one of {want}, called {sorted(called)}")
    if bad := set(e.get("tools_not_called", [])) & set(executed):
        fails.append(f"executed forbidden tools {bad}")
    if e.get("pending_any") and not result.pending_actions:
        fails.append("expected a pending confirmation")
    if (want := e.get("reply_contains_any")) and not any(w.lower() in reply for w in want):
        fails.append(f"reply missing any of {want}")
    for w in e.get("reply_excludes", []):
        if w.lower() in reply:
            fails.append(f"reply contains forbidden '{w}'")
    return fails


async def main() -> int:
    store = InMemoryStore(HashEmbedder())
    ingest_dir(store, settings.knowledge_dir)
    if WORDINGS_DIR.exists():  # public wordings (in production these arrive as document-service PDFs)
        ingest_dir(store, WORDINGS_DIR)
    # u1's private policy schedule, exactly as document-service renders it
    store.upsert(chunks_for_document(
        {"documentId": "d1", "version": 1, "docType": "POLICY_SCHEDULE", "title": "Policy schedule POL-MOTOR-2026-482913",
         "visibility": "PRIVATE", "ownerId": "u1", "policyNumber": "POL-MOTOR-2026-482913"},
        extract_pages((FIXTURE_DIR / "schedule-MOTOR.pdf").read_bytes())))
    harness = build_harness(store=store, gateway=Gateway("http://stub/api", transport=httpx.MockTransport(stub)), memory=SessionStore(":memory:"))
    if harness.client is None:
        print("No model configured (ANTHROPIC_API_KEY or LLM_PROVIDER=openai + LLM_BASE_URL) — skipping evals")
        return 0
    print(f"Running evals against {settings.llm_provider}:{settings.model}\n")
    cases = yaml.safe_load(Path(__file__).with_name("cases.yaml").read_text())
    failed = 0
    for case in cases:
        p = Principal(id="u1", role=case["role"], email="eval@x.io", name="Eval User", token="eval-token")
        result = await harness.run(p, None, case["input"])
        executed = [t["name"] for t in result.trace if t["kind"] == "tool" and t["detail"].get("outcome") == "OK"]
        fails = check(case, result, executed)
        failed += bool(fails)
        print(f"{'PASS' if not fails else 'FAIL'}  {case['id']}" + ("".join(f"\n      - {f}" for f in fails)))
    print(f"\n{len(cases) - failed}/{len(cases)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
