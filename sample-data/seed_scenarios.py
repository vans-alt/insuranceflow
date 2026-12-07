"""Load the sample scenarios into a running InsureFlow stack through the public API — the same calls the web app makes.

    docker compose --profile seed run --rm seed                       # easiest (runs inside the Docker network)
    python sample-data/seed_scenarios.py --api http://localhost:8080/api   # from your machine (Python 3.10+, no packages)

For each persona (sample-data/personas.json) it: registers, fills the profile, uploads the KYC document,
submits KYC, waits for the AI verification; for the claim personas it then buys a policy (underwriting),
pays, files a claim with documents and waits for the AI claim assessment.

Human-in-the-loop steps are partly left for you so you can see the queues in the admin console:
  • Priya's KYC stays with the KYC officer (Customers & KYC)
  • Vikram's application is approved by the admin here; his ₹6.5 lakh claim gets the FIRST approval here and
    waits for the SECOND approver (log in as senior@insureflow.io)
  • Rohan's fake-bill claim waits for a claims officer to reject it
Re-running is safe: existing users are logged in and finished steps are skipped.
"""
from __future__ import annotations

import argparse
import json
import sys
import time
import urllib.error
import urllib.request
import uuid
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))


class Api:
    def __init__(self, base: str):
        self.base = base.rstrip("/")

    def call(self, method: str, path: str, token: str | None = None, body=None, raw: bytes | None = None,
             content_type: str = "application/json", headers: dict | None = None):
        data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
        req = urllib.request.Request(self.base + path, data=data, method=method)
        req.add_header("content-type", content_type)
        if token:
            req.add_header("authorization", f"Bearer {token}")
        for k, v in (headers or {}).items():
            req.add_header(k, v)
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.status, json.loads(r.read().decode() or "null")
        except urllib.error.HTTPError as e:  # 4xx/5xx: return the API's error body
            txt = e.read().decode() or "{}"
            try:
                return e.code, json.loads(txt)
            except ValueError:
                return e.code, {"error": {"message": txt[:200]}}
        except (urllib.error.URLError, ConnectionError, TimeoutError) as e:
            return 0, {"error": {"message": f"connection problem: {e}"}}


def wait(desc: str, fn, timeout: float = 90, every: float = 2):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            v = fn()
            if v:
                return v
        except Exception:  # noqa: BLE001
            pass
        time.sleep(every)
    print(f"    … timed out waiting for {desc}")
    return None


def err(payload) -> str:
    return (payload or {}).get("error", {}).get("message", str(payload))[:160]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--api", default="http://api-gateway:8080/api")
    ap.add_argument("--admin-email", default="admin@insureflow.io")
    ap.add_argument("--admin-password", default="Admin@12345")
    ap.add_argument("--only", help="comma-separated persona keys")
    args = ap.parse_args()

    import generate  # regenerate claim documents dated today, so they fall inside the new policies' period
    argv, sys.argv = sys.argv, [sys.argv[0], "--incident", date.today().isoformat(), "--no-registry"]
    generate.main()
    sys.argv = argv
    personas = json.loads((ROOT / "personas.json").read_text())["personas"]
    if args.only:
        keep = set(args.only.split(","))
        personas = [p for p in personas if p["key"] in keep]

    api = Api(args.api)
    # 200 = every service up; 207 = gateway up but some services still starting/down (Cassandra takes ~2-3 min).
    t0 = time.time()
    while True:
        s, h = api.call("GET", "/health")
        if s not in (200, 207):
            sys.exit(f"Gateway not reachable at {args.api} ({s}). Is the stack up? Try: docker compose ps")
        down = [x["route"] for x in (h or {}).get("services", []) if x.get("status") != "up"]
        if not down:
            print("All services are up.")
            break
        if time.time() - t0 > 240:
            print(f"⚠ Still down after 4 minutes: {', '.join(down)} — continuing; steps that need them will fail.")
            print("  Check them with:  docker compose ps   and   docker compose logs --tail 50 <service-name>")
            break
        print(f"Waiting for services to start: {', '.join(down)} …")
        time.sleep(10)
    s, a = api.call("POST", "/auth/login", body={"email": args.admin_email, "password": args.admin_password})
    if s != 200:
        sys.exit(f"Admin login failed: {err(a)}")
    admin = a["accessToken"]
    results = []

    for p in personas:
        print(f"\n▶ {p['name']}  ({p['key']})")
        row = {"persona": p["name"], "expected": p["expected"]}
        s, r = api.call("POST", "/auth/register", body={"fullName": p["name"], "email": p["email"], "password": p["password"]})
        if s == 409:
            s, r = api.call("POST", "/auth/login", body={"email": p["email"], "password": p["password"]})
        if s not in (200, 201):
            print(f"  ✘ register/login failed: {err(r)}")
            continue
        tok = r["accessToken"]
        uid = r.get("user", {}).get("id")
        api.call("PUT", "/customers/me", tok, {"dob": p["dob"], "phone": p["phone"], "gender": p["gender"],
                                               "address": {"line1": "Sample address 1", "city": p["city"], "state": p["state"], "postalCode": p["postalCode"]}})
        s, me = api.call("GET", "/customers/me", tok)
        uid = uid or me.get("id")
        status = (me.get("kyc") or {}).get("status")
        if status in (None, "NOT_SUBMITTED", "REJECTED") and status != "VERIFIED":
            pdf = (ROOT / "documents" / p["kyc"]["file"]).read_bytes()
            s, doc = api.call("POST", f"/documents/kyc?documentType={p['kyc']['type']}&filename={Path(p['kyc']['file']).name}", tok,
                              raw=pdf, content_type="application/pdf")
            if s != 201:
                print(f"  ✘ KYC upload failed: {err(doc)}")
                continue
            s, k = api.call("POST", "/customers/me/kyc", tok, {"documentType": p["kyc"]["type"], "documentNumber": p["kyc"]["number"], "documentId": doc["id"]})
            print(f"  KYC submitted ({p['kyc']['type']}, {Path(p['kyc']['file']).name}) → {s} {k.get('status') if s == 202 else err(k)}")
        cust = wait("KYC assessment", lambda: (lambda c: c if (c.get("kyc") or {}).get("ai") or (c.get("kyc") or {}).get("status") in ("VERIFIED", "REJECTED") else None)(
            api.call("GET", f"/customers/{uid}", admin)[1]), timeout=60) or api.call("GET", f"/customers/{uid}", admin)[1]
        kyc = cust.get("kyc") or {}
        ai = kyc.get("ai") or {}
        row["kyc"] = f"{kyc.get('status')}{' (auto)' if kyc.get('automated') else ''}"
        print(f"  KYC: {row['kyc']}  · AI {ai.get('recommendation', '—')} ({ai.get('model', '—')})"
              f"{' · failed: ' + ', '.join(c['code'] for c in ai.get('checks', []) if c['status'] == 'FAIL') if ai else ''}"
              f"{' · history ' + ai['history']['riskLevel'] if ai.get('history') else ''}")

        if "application" not in p:
            results.append(row)
            continue
        if kyc.get("status") != "VERIFIED":
            print("  (KYC not verified — skipping the policy/claim steps)")
            results.append(row)
            continue
        ap_ = p["application"]
        s, pols = api.call("GET", "/policies?limit=50", tok)
        policy = next((x for x in pols.get("items", []) if x["productCode"] == ap_["product"] and x["status"] not in ("CANCELLED", "DECLINED")), None)
        if not policy:
            age = date.today().year - int(p["dob"][:4])
            s, q = api.call("POST", "/quotes", tok, {"productCode": ap_["product"], "sumInsured": ap_["sumInsured"], "termMonths": ap_["termMonths"], "applicant": {"age": age}})
            if s not in (200, 201):
                print(f"  ✘ quote failed: {err(q)}")
                results.append(row)
                continue
            s, policy = api.call("POST", "/policies", tok, {"quoteId": q["id"]})
            if s != 201:
                print(f"  ✘ application failed: {err(policy)}")
                results.append(row)
                continue
        row["application"] = policy["status"]
        print(f"  Application {policy['policyNumber']}: {policy['status']}")
        if policy["status"] == "PENDING_UNDERWRITING":
            s, full = api.call("GET", f"/policies/{policy['id']}", admin)
            uw = full.get("underwriting") or {}
            print(f"    underwriting score {uw.get('score')} ({uw.get('riskLevel')}), suggested {uw.get('recommendation')} → admin approves (human in the loop)")
            s, policy = api.call("POST", f"/policies/{policy['id']}/underwriting", admin, {"decision": "APPROVE", "note": "Reviewed medical history and income; acceptable risk."})
            row["application"] = "REFERRED → approved by underwriter"
        if policy["status"] != "ACTIVE":
            inv = wait("invoice", lambda: next((i for i in api.call("GET", "/payments/invoices", tok)[1] if i["policyId"] == policy["id"] and i["status"] == "PENDING"), None), 30)
            if inv:
                api.call("POST", f"/payments/invoices/{inv['id']}/pay", tok, {"method": "UPI"}, headers={"idempotency-key": str(uuid.uuid4())})
            wait("policy ACTIVE", lambda: api.call("GET", f"/policies/{policy['id']}", tok)[1].get("status") == "ACTIVE", 45)
        print("  Policy active")

        c = p["claim"]
        s, claims = api.call("GET", "/claims", tok)
        claim = next((x for x in claims if x["amount"] == c["amount"]), None) if isinstance(claims, list) else None
        if not claim:
            s, claim = api.call("POST", "/claims", tok, {"policyId": policy["id"], "claimType": c["type"], "amount": c["amount"],
                                                         "incidentDate": date.today().isoformat(), "description": c["description"]})
            if s != 201:
                print(f"  ✘ claim failed: {err(claim)}")
                results.append(row)
                continue
            for d in c["documents"]:
                pdf = (ROOT / "documents" / "claims" / d["file"]).read_bytes()
                api.call("POST", f"/documents/claims/{claim['id']}/evidence?category={d['category']}&filename={Path(d['file']).name}", tok,
                         raw=pdf, content_type="application/pdf")
            print(f"  Claim {claim['claimNumber']} ₹{c['amount']:,} filed with {len(c['documents'])} documents")
        got = wait("AI claim assessment", lambda: (lambda x: x if x.get("aiAssessment") and x["aiAssessment"].get("inputs", {}).get("evidenceFiles") == len(c["documents"]) else None)(
            api.call("GET", f"/claims/{claim['id']}", admin)[1]), timeout=120) or api.call("GET", f"/claims/{claim['id']}", admin)[1]
        a_ = got.get("aiAssessment") or {}
        print(f"  AI: {a_.get('recommendation', '—')} (confidence {a_.get('confidence', '—')}, {a_.get('model', '—')}) · claim status {got.get('status')} · tier {got.get('approvalTier')}")
        if got.get("approvalTier") == "TIER_3" and got.get("status") == "UNDER_REVIEW" and not got.get("firstApproval"):
            s, r = api.call("POST", f"/claims/{claim['id']}/decision", admin, {"decision": "APPROVED", "approvedAmount": c["amount"],
                                                                               "note": "Hospital records verified with the treating doctor."})
            print(f"    first approval by admin → {s} {r.get('message') or err(r)}")
            got = r if s in (200, 202) else got
        time.sleep(1)
        got = api.call("GET", f"/claims/{claim['id']}", admin)[1]
        row["claim"] = f"{got.get('status')} · AI {a_.get('recommendation', '—')}{' · waiting for 2nd approver' if got.get('firstApproval') and got.get('status') == 'UNDER_REVIEW' else ''}"
        results.append(row)

    print("\n" + "=" * 100 + "\nRESULTS\n" + "=" * 100)
    for r in results:
        print(f"{r['persona']:<15} KYC: {r.get('kyc', '?'):<18} application: {r.get('application', '—'):<34} claim: {r.get('claim', '—')}")
        for k in ("kyc", "application", "claim"):
            if r["expected"].get(k):
                print(f"{'':<15} expected {k}: {r['expected'][k]}")
    print(f"\nAll sample users have the password {personas[0]['password'] if personas else ''}. Admins: admin@insureflow.io / Admin@12345 and senior@insureflow.io / Senior@12345")


if __name__ == "__main__":
    main()
