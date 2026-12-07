# ADR-0006: AI-assisted KYC, underwriting and claim approval tiers

**Status:** accepted · 2026-12

## Context
Customers could buy cover and claim with an unverified identity, every application was accepted, and any single
admin could approve any claim amount. We want insurer-grade controls without slowing down the honest majority,
and the AI must stay an assistant: people make the hard calls.

## Decisions

### 1. KYC verification (customer-service + document-service + agent-service)
- The customer uploads the identity document (`POST /documents/kyc`, PRIVATE, never indexed into RAG) and submits
  type + number. customer-service validates the typed number (PAN structure, Aadhaar Verhoeff checksum, passport/DL
  formats), stores only a masked copy + `kycHash = sha256("TYPE:NUMBER")`, and publishes `customer.kyc_submitted`.
- agent-service `app/kyc.py` runs **deterministic document checks**: belongs to this customer · readable ·
  not produced by editing software (PDF metadata) · not a SPECIMEN · looks like the declared document · printed number
  is valid (checksum) and **matches the typed number by hash** · name and date of birth match the profile · not expired.
- **History**: earlier KYC rejections, InsureFlow claims (rejected / HIGH fraud risk), cancelled policies, and an
  industry fraud registry (simulated by `content/kyc/industry-registry.json`, keyed by the same hash).
- The model receives only check results and an anonymised excerpt (no names, numbers or dates) and writes the summary.
  `enforce()` can only make the verdict stricter.
- customer-service `kycPolicy.js`: **auto-VERIFY** only if every check passed, history is clean and confidence ≥ 0.85;
  **auto-REJECT** only on hard evidence (forged/edited/expired/someone else's document, or confirmed fraud);
  everything else stays PENDING for a KYC officer. Officers can override any decision with a note. The customer sees
  a plain reason, never registry details. KYC must be VERIFIED to buy a policy and before any claim is approved.

### 2. Underwriting (policy-service `underwriting.js`)
Explainable points: city tier (illustrative table), age, sum insured vs plan maximum, ₹1 Cr+ life cover, InsureFlow
claim and policy history. Score ≤ 20 → approved automatically (PENDING_PAYMENT, `policy.created` → invoice).
Otherwise PENDING_UNDERWRITING with a suggestion (approve/decline) → an underwriter decides
(`POST /policies/:id/underwriting`). Nothing is declined automatically.

### 3. Claim approval tiers (claims-service `tiers.js`)
≤ ₹1 lakh: one officer, straight-through possible · ₹1–5 lakh: one officer, never straight-through ·
> ₹5 lakh: **two different approvers** (first approval recorded, second must be another admin; a second admin
`senior@insureflow.io` is seeded). Approval is refused while the customer's KYC is not VERIFIED.

### 4. Guardrails
Prompt validation (size, injection/jailbreak phrases, zero-width characters, encoded payloads, spam, clients asking
for other people's records), a record-access guard that re-checks every tool result for foreign `customerId/ownerId`
and strips admin-only fields, an audit trail (`GET /agent/audit`), and LLM resource validation
(`app/llm_check.py`, `GET /agent/llm/validate`, `make validate-llm`).

## Consequences
+ Forged, edited, expired and borrowed documents are stopped without a human; honest customers are verified in seconds.
+ Every automatic decision is explainable (checks, points, tiers) and overridable by a person.
− Photos/scans can't be read yet (no OCR) — they always go to a KYC officer.
− The city table and registry are sample data; replace them with your portfolio data and a real bureau integration.
