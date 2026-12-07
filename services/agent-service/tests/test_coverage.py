"""Coverage validation through the agent: policy-service result + wording clauses from RAG + explanation."""
import asyncio
from types import SimpleNamespace

import httpx

from app.auth import Principal
from app.coverage import coverage_with_clauses
from harness.tools import Gateway
from conftest import FakeModel, response, text

ME = Principal(id="cust1", role="CLIENT", email="a@x.io", name="A", token="t")
RESULT = {"policyId": "p1", "policyNumber": "POL-1", "productCode": "HEALTH", "verdict": "NOT_COVERED", "maxPayable": 0, "remainingCover": 500000,
          "checks": [{"code": "WAITING_INITIAL", "label": "30-day initial waiting period", "status": "FAIL", "detail": "Illness 0 days after start", "clause": "Waiting periods"},
                     {"code": "SUM_INSURED", "label": "Within the cover left", "status": "PASS", "detail": "₹5,00,000 left", "clause": "Sum insured"}]}


class Store:
    def __init__(self):
        self.calls = []

    def search(self, q, k, owner_id=None, include_public=True, doc_id=None):
        self.calls.append(owner_id)
        return [{"product_code": "MOTOR", "doc_type": "POLICY_WORDING", "heading": "Waiting periods", "text": "x\nmotor"},
                {"product_code": "HEALTH", "doc_type": "POLICY_WORDING", "heading": "Waiting periods", "source": "Health Shield wording",
                 "text": "Health Shield — Waiting periods\n- Initial waiting period: 30 days for any illness (accidents covered from day one)."}]


def handler(req: httpx.Request):
    assert req.headers["authorization"] == "Bearer t"  # the user's own token: policy-service enforces ownership
    return httpx.Response(200, json=RESULT)


def test_checks_get_their_wording_clause_and_explanation():
    store = Store()
    client = FakeModel([response(text("Not covered yet: illnesses have a 30-day waiting period (Waiting periods)."))])
    out = asyncio.run(coverage_with_clauses(Gateway("http://gw", transport=httpx.MockTransport(handler)), store, ME, "p1",
                                            {"claimType": "HOSPITALISATION", "incidentDate": "2026-12-03", "amount": 1000, "cause": "ILLNESS"}, client, "m"))
    wording = out["checks"][0]["wording"]
    assert wording["heading"] == "Waiting periods" and "30 days" in wording["text"] and "motor" not in wording["text"]
    assert "30-day" in out["explanation"] and out["explainedBy"] == "m"
    assert store.calls[0] == "cust1"  # search scoped to the customer's visible documents


def test_without_model_explanation_is_rule_based():
    out = asyncio.run(coverage_with_clauses(Gateway("http://gw", transport=httpx.MockTransport(handler)), Store(), ME, "p1",
                                            {"claimType": "HOSPITALISATION", "incidentDate": "2026-12-03", "amount": 1000}))
    assert out["explanation"].startswith("This doesn't look covered")
