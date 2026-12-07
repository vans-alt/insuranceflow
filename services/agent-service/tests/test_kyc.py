"""KYC verification: genuine vs fake documents, history, hard rules and the publish pipeline."""
from __future__ import annotations

import asyncio
import json
from datetime import date
from pathlib import Path

import httpx
import pytest

from app.auth import Principal
from app.kyc import (KycVerdict, KycVerifier, anonymise, enforce, history_assessment, kyc_hash, number_valid,
                     verhoeff_digit, verhoeff_valid)
from harness.tools import Gateway
from conftest import FakeModel, response, text

FIX = Path(__file__).parent / "fixtures" / "kyc"
PERSONAS = {p["key"]: p for p in json.loads((FIX / "personas.json").read_text())["personas"]}
SYSTEM = Principal(id="system", role="ADMIN", email="", name="sys", token="t")
TODAY = date(2026, 12, 3)


def test_verhoeff_and_formats():
    base = "23412341234"
    good = base + verhoeff_digit(base)
    assert verhoeff_valid(good) and not verhoeff_valid(good[:-1] + str((int(good[-1]) + 1) % 10))
    assert number_valid("PAN", "BQSPS4821K")[0]
    assert not number_valid("PAN", "BQSCS4821K")[0]  # company PAN, not an individual
    assert number_valid("PASSPORT", "M4821736")[0]
    assert number_valid("DRIVING_LICENSE", "GJ0120090012345")[0]


class Services:
    """Fake gateway: one customer whose KYC points at a sample document; history configurable."""

    def __init__(self, persona: str, claims=None, fraud=None, policies=None, kyc_history=None, owner="cust1"):
        self.p = PERSONAS[persona]
        self.claims, self.fraud, self.policies = claims or [], fraud or {}, policies or []
        self.kyc_history, self.owner = kyc_history or [], owner

    def handler(self, req: httpx.Request) -> httpx.Response:
        path = req.url.path
        if path == "/customers/cust1":
            return httpx.Response(200, json={"id": "cust1", "fullName": self.p["name"], "dob": self.p["dob"], "address": {"city": self.p["city"]},
                                             "kyc": {"status": "PENDING", "documentType": self.p["kyc"]["type"], "documentId": "doc1",
                                                     "submittedAt": "2026-12-03T05:00:00Z"}, "kycHistory": self.kyc_history})
        if path == "/documents/doc1":
            return httpx.Response(200, json={"id": "doc1", "ownerId": self.owner, "docType": "KYC_DOCUMENT", "category": self.p["kyc"]["type"],
                                             "contentType": "application/pdf"})
        if path == "/documents/doc1/download":
            return httpx.Response(200, content=(FIX / Path(self.p["kyc"]["file"]).name).read_bytes())
        if path == "/claims":
            return httpx.Response(200, json=self.claims)
        if path == "/policies":
            return httpx.Response(200, json={"items": self.policies})
        if path.startswith("/fraud/claims/"):
            f = self.fraud.get(path.rsplit("/", 1)[-1])
            return httpx.Response(200, json=f) if f else httpx.Response(404, json={"error": {"message": "none"}})
        return httpx.Response(404, json={"error": {"message": path}})


def verify(persona: str, model_reply: str | None = None, registry=None, **svc):
    s = Services(persona, **svc)
    published = []

    async def publish(t, d, cid=None):
        published.append((t, d))

    client = FakeModel([response(text(model_reply))]) if model_reply else None
    v = KycVerifier(Gateway("http://gw", transport=httpx.MockTransport(s.handler)), client, "deepseek-test", publish,
                    principal_factory=lambda: SYSTEM, registry=registry or {})
    h = kyc_hash(PERSONAS[persona]["kyc"]["type"], PERSONAS[persona]["kyc"]["number"])
    out = asyncio.run(v.assess("cust1", h, today=TODAY))
    return out, published, client


VERIFY = json.dumps({"recommendation": "VERIFY", "confidence": 0.95, "summary": "All checks passed.", "customer_message": "Verified."})


def test_genuine_document_clean_history_is_verified():
    out, published, client = verify("ananya", VERIFY)
    assert out["recommendation"] == "VERIFY" and not out["hardFail"]
    assert all(c["status"] == "PASS" for c in out["checks"])
    assert published[0][0] == "kyc.assessed"
    assert published[1][0] == "document.validated" and published[1][1]["documentId"] == "doc1"
    prompt = client.requests[0]["messages"][0]["content"]
    for secret in ("Ananya", "Sharma", "BQSPS4821K", "15/08/1992"):
        assert secret.lower() not in prompt.lower(), secret  # the model never sees the identity itself


@pytest.mark.parametrize("persona,code", [("kiran", "INTEGRITY"), ("sneha", "NUMBER_VALID"), ("arjun", "EXPIRY"),
                                          ("meera", "SPECIMEN"), ("neha", "DOB_MATCH")])
def test_fake_documents_are_rejected_with_hard_evidence(persona, code):
    out, *_ = verify(persona, VERIFY)  # even if the model says VERIFY
    assert out["recommendation"] == "REJECT" and out["hardFail"] is True
    assert any(c["code"] == code and c["status"] == "FAIL" for c in out["checks"])
    assert "fraud" not in (out["customerMessage"] or "").lower()


def test_confirmed_fraud_in_registry_rejects_genuine_document():
    p = PERSONAS["rahul"]
    reg = {kyc_hash(p["kyc"]["type"], p["kyc"]["number"]): [{"type": "FRAUD_CONFIRMED", "insurer": "X", "year": 2024, "detail": "staged accident"}]}
    out, *_ = verify("rahul", VERIFY, registry=reg)
    assert all(c["status"] == "PASS" for c in out["checks"])
    assert out["recommendation"] == "REJECT" and out["hardFail"] and out["history"]["riskLevel"] == "HIGH"
    assert "contact" in out["customerMessage"].lower() and "registry" not in out["customerMessage"].lower()


def test_rejected_claims_elsewhere_go_to_a_person():
    p = PERSONAS["priya"]
    reg = {kyc_hash(p["kyc"]["type"], p["kyc"]["number"]): [{"type": "CLAIM_REJECTED", "year": 2023}, {"type": "CLAIM_REJECTED", "year": 2025}]}
    out, *_ = verify("priya", VERIFY, registry=reg)
    assert out["recommendation"] == "REVIEW" and not out["hardFail"] and out["history"]["riskLevel"] == "MEDIUM"


def test_internal_fraud_history_counts():
    out, *_ = verify("ananya", VERIFY, claims=[{"id": "c9", "claimNumber": "CLM-9", "status": "REJECTED", "createdAt": "2025-01-01"}],
                     fraud={"c9": {"riskBand": "HIGH", "fraudFlags": ["DUPLICATE_BILL"]}})
    assert out["recommendation"] == "REJECT" and out["hardFail"]


def test_document_of_another_customer_is_refused():
    out, *_ = verify("ananya", VERIFY, owner="someone-else")
    assert out["recommendation"] == "REJECT" and out["checks"][0]["code"] == "OWNERSHIP"


def test_without_model_rules_only_still_decides():
    out, *_ = verify("ananya", None)
    assert out["model"] == "rules-only" and out["recommendation"] == "VERIFY"
    out, *_ = verify("kiran", None)
    assert out["recommendation"] == "REJECT"


def test_model_reject_without_evidence_is_only_a_review():
    v, hard = enforce(KycVerdict(recommendation="REJECT", confidence=0.9, summary="looks odd"), [{"code": "X", "status": "PASS", "hard": False}],
                      {"confirmedFraud": False, "riskLevel": "NONE"})
    assert v.recommendation == "REVIEW" and not hard


def test_history_levels():
    h = history_assessment(kyc_history=[{"status": "REJECTED"}, {"status": "REJECTED"}], claims=[], fraud_by_claim={}, policies=[],
                           registry_records=[], today=TODAY)
    assert h["riskLevel"] == "MEDIUM" and not h["confirmedFraud"]


def test_anonymise_removes_identity():
    s = anonymise("Name: ANANYA SHARMA  PAN: BQSPS4821K  DOB: 15/08/1992", {"fullName": "Ananya Sharma"})
    assert "ANANYA" not in s and "BQSPS4821K" not in s and "1992" not in s


def test_failing_checks_cite_the_kyc_rulebook():
    from rag.embeddings import get_embedder
    from rag.store import InMemoryStore, ingest_dir
    store = InMemoryStore(get_embedder("hash"))
    ingest_dir(store, Path(__file__).parent.parent / "knowledge")
    s = Services("arjun")
    published = []

    async def publish(t, d, cid=None):
        published.append(d)

    v = KycVerifier(Gateway("http://gw", transport=httpx.MockTransport(s.handler)), None, "m", publish,
                    principal_factory=lambda: SYSTEM, registry={}, store=store)
    p = PERSONAS["arjun"]
    out = asyncio.run(v.assess("cust1", kyc_hash(p["kyc"]["type"], p["kyc"]["number"]), today=TODAY))
    expiry = next(c for c in out["checks"] if c["code"] == "EXPIRY")
    assert expiry["rule"].startswith("KYC-9")
    assert any(r["rule"].startswith("KYC-9") and "expired" in r["text"].lower() for r in out["rules"])


def test_history_rejection_cites_kyc_10():
    p = PERSONAS["rahul"]
    reg = {kyc_hash(p["kyc"]["type"], p["kyc"]["number"]): [{"type": "FRAUD_CONFIRMED", "year": 2024}]}
    out, *_ = verify("rahul", None, registry=reg)
    assert out["history"]["rule"].startswith("KYC-10")
