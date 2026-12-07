"""Tool registry — the agent's hands.

Each tool declares:
  • roles  — who may ever see it (the model is never even TOLD about tools outside its role)
  • risk   — READ executes immediately; WRITE needs explicit user confirmation (human-in-the-loop)
  • args   — a Pydantic model → JSON schema for the model + strict validation of what it sends
  • handler— an HTTP call through the API gateway using the *user's own token*

Deliberately missing: any tool that moves money (pay invoice, change bank details) or edits
another user's data. Capabilities the agent must never have are simply not built.
"""
from __future__ import annotations

from dataclasses import dataclass
from enum import Enum
from typing import Any, Awaitable, Callable, Literal, Optional

import httpx
from pydantic import BaseModel, Field

from app.auth import Principal


class Risk(str, Enum):
    READ = "READ"
    WRITE = "WRITE"


CLIENT, ADMIN = "CLIENT", "ADMIN"
BOTH = frozenset({CLIENT, ADMIN})


class ToolError(Exception):
    pass


class Gateway:
    """Thin HTTP client to the API gateway that forwards the user's JWT."""

    def __init__(self, base_url: str, timeout: float = 10.0, transport: httpx.AsyncBaseTransport | None = None):
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self.transport = transport

    async def call(self, principal: Principal, method: str, path: str, json: Any = None, params: dict | None = None) -> Any:
        headers = {"authorization": f"Bearer {principal.token}", "x-actor": "ai-agent"}
        async with httpx.AsyncClient(base_url=self.base_url, timeout=self.timeout, transport=self.transport) as c:
            r = await c.request(method, path, json=json, params={k: v for k, v in (params or {}).items() if v is not None}, headers=headers)
        if r.status_code >= 400:
            try:
                msg = r.json().get("error", {}).get("message", r.text)
            except ValueError:
                msg = r.text
            raise ToolError(f"{r.status_code}: {msg}")
        return r.json() if r.content else {"ok": True}

    async def download(self, principal: Principal, path: str) -> bytes:
        """Binary GET (PDFs) through the gateway with the caller's token."""
        headers = {"authorization": f"Bearer {principal.token}", "x-actor": "ai-agent"}
        async with httpx.AsyncClient(base_url=self.base_url, timeout=max(self.timeout, 30), transport=self.transport) as c:
            r = await c.get(path, headers=headers)
        if r.status_code >= 400:
            raise ToolError(f"{r.status_code}: download failed")
        return r.content


Handler = Callable[[Gateway, Principal, BaseModel], Awaitable[Any]]


@dataclass(frozen=True)
class Tool:
    name: str
    description: str
    args: type[BaseModel]
    roles: frozenset[str]
    risk: Risk
    handler: Handler
    confirm_template: str = ""  # human-readable summary shown on the approval card

    def schema(self) -> dict[str, Any]:
        s = self.args.model_json_schema()
        s.pop("title", None)
        return {"name": self.name, "description": self.description, "input_schema": s}

    def summarize(self, args: BaseModel) -> str:
        return self.confirm_template.format(**args.model_dump()) if self.confirm_template else f"{self.name}({args.model_dump()})"


# ───────────────────────────── argument models ─────────────────────────────
class NoArgs(BaseModel):
    pass


class KnowledgeArgs(BaseModel):
    query: str = Field(..., min_length=3, max_length=300, description="What to look up in policy wordings, FAQs and claim procedures")


class IdArgs(BaseModel):
    id: str = Field(..., min_length=3, max_length=64, description="Resource id or number")


class QuoteArgs(BaseModel):
    product_code: Literal["HEALTH", "MOTOR", "LIFE", "TRAVEL"]
    sum_insured: float = Field(..., gt=0, description="Sum insured in INR")
    term_months: int = Field(..., description="HEALTH 12/24/36, MOTOR 12, LIFE 120/240/360, TRAVEL 1/3/6/12")
    age: Optional[int] = Field(None, ge=0, le=100, description="Applicant age (HEALTH, LIFE, TRAVEL)")
    smoker: Optional[bool] = None
    pre_existing_conditions: Optional[list[str]] = None
    vehicle_year: Optional[int] = Field(None, description="MOTOR only")
    vehicle_registration: Optional[str] = Field(None, description="MOTOR only, e.g. KA01AB1234")
    no_claim_bonus_percent: Optional[int] = Field(None, description="MOTOR only: 0,20,25,35,45,50")
    destination: Optional[Literal["DOMESTIC", "ASIA", "EUROPE", "USA_CANADA", "WORLDWIDE"]] = Field(None, description="TRAVEL only")


class PurchaseArgs(BaseModel):
    quote_id: str = Field(..., description="Quote id returned by create_quote")


class FileClaimArgs(BaseModel):
    policy_id: str
    claim_type: str = Field(..., description="HEALTH: HOSPITALISATION|DAY_CARE|OTHER; MOTOR: ACCIDENT|THEFT|NATURAL_CALAMITY|THIRD_PARTY|OTHER; LIFE: DEATH|TERMINAL_ILLNESS; TRAVEL: MEDICAL_EMERGENCY|TRIP_DELAY|BAGGAGE_LOSS|OTHER")
    amount: float = Field(..., gt=0)
    incident_date: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")
    description: str = Field(..., min_length=20, max_length=2000)


class CoverageArgs(BaseModel):
    policy_id: str = Field(..., description="policy id or policy number")
    claim_type: str = Field(..., description="same codes as file_claim")
    incident_date: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")
    amount: float = Field(..., gt=0)
    cause: str = Field("OTHER", pattern=r"^(ACCIDENT|ILLNESS|OTHER)$", description="ACCIDENT skips the 30-day illness waiting period")
    condition: Optional[str] = Field(None, max_length=300, description="diagnosis or procedure, e.g. 'cataract surgery'")
    pre_existing: bool = False


class ClaimListArgs(BaseModel):
    status: Literal["SUBMITTED", "UNDER_REVIEW", "APPROVED", "REJECTED", "PAID"] = "UNDER_REVIEW"


class DecideClaimArgs(BaseModel):
    claim_id: str
    decision: Literal["APPROVED", "REJECTED"]
    approved_amount: Optional[float] = Field(None, gt=0)
    note: str = Field(..., min_length=5, max_length=500, description="Reason recorded on the claim and sent to the customer")


class DocumentListArgs(BaseModel):
    doc_type: Optional[Literal["POLICY_WORDING", "POLICY_SCHEDULE", "CLAIM_DECISION_LETTER"]] = None


class CustomerIdArgs(BaseModel):
    customer_id: str = Field(..., min_length=3, max_length=64, description="Customer (user) id")


class CustomerDocSearchArgs(BaseModel):
    customer_id: str = Field(..., min_length=3, max_length=64, description="Customer (user) id")
    query: str = Field(..., min_length=3, max_length=300, description="What to look for in that customer's policy schedules and claim letters")


class CustomerSearchArgs(BaseModel):
    q: Optional[str] = Field(None, max_length=80)
    kyc_status: Optional[Literal["NOT_SUBMITTED", "PENDING", "VERIFIED", "REJECTED"]] = None


# ───────────────────────────── handlers ─────────────────────────────
async def _products(gw, p, a):
    return [{k: x[k] for k in ("code", "name", "description", "minSumInsured", "maxSumInsured", "terms", "coverage")} for x in await gw.call(p, "GET", "/products")]


async def _create_quote(gw, p, a: QuoteArgs):
    body: dict[str, Any] = {"productCode": a.product_code, "sumInsured": a.sum_insured, "termMonths": a.term_months}
    if a.age is not None:
        body["applicant"] = {"age": a.age, "smoker": bool(a.smoker), "preExistingConditions": a.pre_existing_conditions or []}
    if a.product_code == "MOTOR":
        body["vehicle"] = {"year": a.vehicle_year, "registrationNumber": a.vehicle_registration, "noClaimBonusPercent": a.no_claim_bonus_percent or 0}
    if a.destination:
        body["destination"] = a.destination
    q = await gw.call(p, "POST", "/quotes", json=body)
    return {"quote_id": q["id"], "product": q["productName"], "sum_insured": q["sumInsured"], "term_months": q["termMonths"], "premium": q["premium"], "expires_at": q["expiresAt"]}


async def _decide_claim(gw, p, a: DecideClaimArgs):
    body = {"decision": a.decision, "note": a.note}
    if a.approved_amount:
        body["approvedAmount"] = a.approved_amount
    return await gw.call(p, "POST", f"/claims/{a.claim_id}/decision", json=body)


async def _file_claim(gw, p, a: FileClaimArgs):
    return await gw.call(p, "POST", "/claims", json={"policyId": a.policy_id, "claimType": a.claim_type, "amount": a.amount, "incidentDate": a.incident_date, "description": a.description})


def _doc_summary(d: dict) -> dict:
    return {k: d.get(k) for k in ("id", "title", "docType", "version", "policyNumber", "claimNumber", "productCode", "updatedAt")}


async def _my_documents(gw, p, a: DocumentListArgs):
    page = await gw.call(p, "GET", "/documents", params={"docType": a.doc_type, "limit": 50})
    return {"documents": [_doc_summary(d) for d in page.get("items", [])],
            "how_to_download": "Open the Documents page in the app (or the policy on the Policies page) and press Download."}


async def _customer_documents(gw, p, a: CustomerIdArgs):
    page = await gw.call(p, "GET", "/documents", params={"customerId": a.customer_id, "limit": 50})
    return [_doc_summary(d) for d in page.get("items", [])]


def build_tools(knowledge_search: Callable[..., list[dict]]) -> list[Tool]:
    """knowledge_search(query, owner_id=None, include_public=True) → hits, filtered inside the vector store."""

    async def _knowledge(gw, p, a: KnowledgeArgs):
        # customers also search their own PDFs; admins search the public corpus
        return knowledge_search(a.query, owner_id=p.id if p.role == CLIENT else None)

    async def _customer_doc_search(gw, p, a: CustomerDocSearchArgs):
        return knowledge_search(a.query, owner_id=a.customer_id, include_public=False)

    return [
        # ── shared ──
        Tool("search_knowledge", "Search policy wordings, exclusions, waiting periods, FAQs and claim procedures — and, for a customer, their own policy schedules and claim decision letters. Use before answering any coverage question.", KnowledgeArgs, BOTH, Risk.READ, _knowledge),
        Tool("list_products", "List insurance products with sum-insured limits, terms and key coverage.", NoArgs, BOTH, Risk.READ, _products),
        # ── client ──
        Tool("get_my_profile", "Get the signed-in customer's profile and KYC status.", NoArgs, frozenset({CLIENT}), Risk.READ,
             lambda gw, p, a: gw.call(p, "GET", "/customers/me")),
        Tool("list_my_policies", "List the signed-in customer's policies with status and dates.", NoArgs, frozenset({CLIENT}), Risk.READ,
             lambda gw, p, a: gw.call(p, "GET", "/policies")),
        Tool("get_policy", "Get one policy (by id or policy number) including coverage and status history.", IdArgs, BOTH, Risk.READ,
             lambda gw, p, a: gw.call(p, "GET", f"/policies/{a.id}")),
        Tool("create_quote", "Calculate a premium quote. Ask the user for any missing required fields first; never guess age or vehicle details.", QuoteArgs, frozenset({CLIENT}), Risk.READ, _create_quote),
        Tool("purchase_policy", "Create a policy from a quote (status PENDING_PAYMENT; the user pays separately in the Payments page). Requires user confirmation.", PurchaseArgs, frozenset({CLIENT}), Risk.WRITE,
             lambda gw, p, a: gw.call(p, "POST", "/policies", json={"quoteId": a.quote_id}),
             confirm_template="Buy policy from quote {quote_id}"),
        Tool("check_coverage", "Check whether an incident would be covered by a policy BEFORE filing a claim: policy in force, "
             "incident in the cover period, claim type, waiting periods, cover left. Returns each check with the wording section "
             "to quote (then use search_knowledge for that clause). Indicative only.", CoverageArgs, BOTH, Risk.READ,
             lambda gw, p, a: gw.call(p, "POST", f"/policies/{a.policy_id}/coverage-check", json={
                 "claimType": a.claim_type, "incidentDate": a.incident_date, "amount": a.amount, "cause": a.cause,
                 "condition": a.condition, "preExisting": a.pre_existing})),
        Tool("list_my_claims", "List the signed-in customer's claims.", NoArgs, frozenset({CLIENT}), Risk.READ,
             lambda gw, p, a: gw.call(p, "GET", "/claims")),
        Tool("get_claim", "Get one claim with its full timeline.", IdArgs, BOTH, Risk.READ,
             lambda gw, p, a: gw.call(p, "GET", f"/claims/{a.id}")),
        Tool("file_claim", "File a new claim against an ACTIVE policy. Collect all fields from the user and read them back before calling. Requires user confirmation.", FileClaimArgs, frozenset({CLIENT}), Risk.WRITE, _file_claim,
             confirm_template="File {claim_type} claim for ₹{amount:,.0f} on policy {policy_id} (incident {incident_date})"),
        Tool("list_my_invoices", "List premium invoices and whether they are paid.", NoArgs, frozenset({CLIENT}), Risk.READ,
             lambda gw, p, a: gw.call(p, "GET", "/payments/invoices")),
        Tool("list_my_documents", "List the signed-in customer's documents: policy schedules, claim decision letters and product policy wordings (PDFs).", DocumentListArgs, frozenset({CLIENT}), Risk.READ, _my_documents),
        Tool("list_my_notifications", "List recent notifications for the signed-in customer.", NoArgs, frozenset({CLIENT}), Risk.READ,
             lambda gw, p, a: gw.call(p, "GET", "/notifications")),
        # ── admin ──
        Tool("list_claims", "Admin: list claims in a work queue by status (default UNDER_REVIEW).", ClaimListArgs, frozenset({ADMIN}), Risk.READ,
             lambda gw, p, a: gw.call(p, "GET", "/claims", params={"status": a.status})),
        Tool("get_fraud_report", "Admin: explainable fraud score, flags and reasons for a claim.", IdArgs, frozenset({ADMIN}), Risk.READ,
             lambda gw, p, a: gw.call(p, "GET", f"/fraud/claims/{a.id}")),
        Tool("search_customers", "Admin: search customers by name/email or KYC status.", CustomerSearchArgs, frozenset({ADMIN}), Risk.READ,
             lambda gw, p, a: gw.call(p, "GET", "/customers", params={"q": a.q, "kycStatus": a.kyc_status})),
        Tool("get_customer", "Admin: get a customer profile by id.", IdArgs, frozenset({ADMIN}), Risk.READ,
             lambda gw, p, a: gw.call(p, "GET", f"/customers/{a.id}")),
        Tool("list_customer_documents", "Admin: list a customer's documents (policy schedules, claim letters).", CustomerIdArgs, frozenset({ADMIN}), Risk.READ, _customer_documents),
        Tool("search_customer_documents", "Admin: search the text of ONE customer's policy schedules and claim letters (e.g. insured details, add-ons, nominees, previous decisions).", CustomerDocSearchArgs, frozenset({ADMIN}), Risk.READ, _customer_doc_search),
        Tool("decide_claim", "Admin: approve or reject a claim. Always fetch the claim and fraud report first and cite them in the note. Requires admin confirmation.", DecideClaimArgs, frozenset({ADMIN}), Risk.WRITE, _decide_claim,
             confirm_template="{decision} claim {claim_id} (amount: {approved_amount}) — note: {note}"),
    ]


class ToolRegistry:
    def __init__(self, tools: list[Tool]):
        self._tools = {t.name: t for t in tools}

    def get(self, name: str) -> Tool | None:
        return self._tools.get(name)

    def for_role(self, role: str) -> list[Tool]:
        return [t for t in self._tools.values() if role in t.roles]

    def names_for_role(self, role: str) -> list[str]:
        return [t.name for t in self.for_role(role)]
