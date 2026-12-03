# ADR-0005: AI claim assessment with a human in the loop

**Status:** accepted · 2026-12

## Context
Claims officers check the same five things on every claim: the customer's personal information (KYC), the
policy details, the medical documentation, previous claim history and, for motor/travel, the accident report.
Customers now upload evidence (PDF/JPEG/PNG) while filing. We want the AI to do the first pass so officers
spend their time on the hard cases, without letting a model decide who gets paid.

## Decision
1. **Evidence upload** — `POST /documents/claims/:claimId/evidence` (document-service). Raw body ≤ 10 MB,
   type checked by magic bytes (not the filename), ≤ 15 files per claim, owner-only, only while the claim is open.
   Stored PRIVATE in Blob under `customers/{id}/claims/{claimNumber}/evidence/`. Emits `document.published`
   with `docType=CLAIM_EVIDENCE`.
2. **Assessment** — agent-service consumes `fraud.scored` and evidence uploads, gathers the facts through the
   gateway (minimised PII: age band, city, KYC status — no names, phone, email or ID numbers), reads PDF text
   (redacted, capped, fenced in `<document>` tags as untrusted), retrieves the matching policy-wording clauses
   and asks the LLM for a JSON verdict: APPROVE / REVIEW / REJECT, confidence, suggested amount, factors.
3. **Hard rules in code** (`enforce`) can only make the outcome more cautious: APPROVE becomes REVIEW when
   documents are missing, KYC isn't verified, fraud is HIGH or the policy isn't in force; the amount is capped at
   min(claimed, sum insured). If the model is unavailable the result is a rules-only REVIEW.
4. **Publication** — `claim.assessed`. claims-service stores it on the claim and shows it to ADMIN only.
   Claimants see just the document pre-check (missing documents + questions).
5. **Straight-through processing** (`stp.js`) — claims-service auto-approves only when the AI says APPROVE,
   confidence ≥ `AUTO_APPROVE_MIN_CONFIDENCE`, amount ≤ `AUTO_APPROVE_MAX_AMOUNT`, fraud score ≤
   `AUTO_APPROVE_MAX_FRAUD_SCORE`, and no documents are missing. **The AI never rejects**; REJECT is a
   recommendation that a claims officer must confirm. Setting `AUTO_APPROVE_MAX_AMOUNT=0` turns STP off.

## Consequences
+ Officers open a claim and see a ready summary, the five factors and the evidence list.
+ Customers learn immediately what's missing instead of waiting days.
− Image evidence isn't read by the model yet (only counted as present); OCR/vision is future work.
− Model quality varies; the hard rules and the human decision are the safety net, and every assessment is
  recorded on the claim timeline (`AI_ASSESSED`) with the model name.
