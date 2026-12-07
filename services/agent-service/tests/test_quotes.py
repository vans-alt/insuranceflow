"""AI quote helper: grounded in wording clauses, valid JSON or a rule-based fallback."""
import asyncio
import json

import httpx

from app.auth import Principal
from app.quotes import explain_premium, explain_quote
from harness.tools import Gateway
from conftest import FakeModel, response, text

ME = Principal(id="cust1", role="CLIENT", email="a@x.io", name="A", token="t")
QUOTE = {"id": "q1", "productCode": "HEALTH", "sumInsured": 500000, "termMonths": 12, "coverage": ["Hospitalisation", "Day care"],
         "premium": {"netPremium": 8000, "tax": 1440, "totalPremium": 9440, "factors": [{"name": "age 30-35", "multiplier": 1.1}, {"name": "base", "multiplier": 1}]}}


class Store:
    def search(self, q, k, owner_id=None, include_public=True, doc_id=None):
        return [{"product_code": "HEALTH", "doc_type": "POLICY_WORDING", "heading": h, "source": "Health Shield",
                 "text": f"Health Shield — {h}\n{t}"} for h, t in [
            ("Waiting periods", "- Initial waiting period: 30 days for any illness (accidents are covered from day one).\n- Specific illnesses: 24 months."),
            ("Key exclusions", "- Cosmetic treatment is not covered.\n- Self-inflicted injuries are not covered."),
            ("In-patient hospitalisation", "Room rent, nursing and doctor fees for stays over 24 hours are covered.")]]


def gw():
    return Gateway("http://gw", transport=httpx.MockTransport(lambda r: httpx.Response(200, json=QUOTE)))


def test_premium_explanation_uses_rating_factors():
    s = explain_premium(QUOTE)
    assert "age 30-35: +10%" in s and "9,440" in s and "base" not in s


def test_model_explanation_is_validated_json():
    reply = json.dumps({"summary": "Good cover.", "covered": ["Hospital stays"], "not_covered": ["Cosmetic"], "waiting_periods": ["30 days for illness"],
                        "premium_explained": "Age adds 10%.", "tips": ["Consider higher cover"]})
    out = asyncio.run(explain_quote(gw(), Store(), ME, "q1", FakeModel([response(text(reply))]), "m"))
    assert out["explainedBy"] == "m" and out["waiting_periods"] == ["30 days for illness"]
    assert {s["heading"] for s in out["sources"]} >= {"Waiting periods", "Key exclusions"}


def test_bad_model_output_falls_back_to_the_wording():
    out = asyncio.run(explain_quote(gw(), Store(), ME, "q1", FakeModel([response(text("sure! here you go"))]), "m"))
    assert out["explainedBy"] == "rules-only"
    assert any("30 days" in w for w in out["waiting_periods"]) and any("Cosmetic" in w for w in out["not_covered"])
