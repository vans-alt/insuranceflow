# ADR-0007: Coverage validation, policy verification, document validation reports, KYC rulebook, quote helper

**Status:** accepted · 2026-12

## Decisions
1. **Coverage validation** — policy-service `coverage.js` answers "would this be covered?" deterministically:
   policy in force, incident inside the period, claim type, waiting periods (30-day illness, 24-month specific
   illnesses, 36-month pre-existing; accidents from day one), suicide clause, trip-delay cap, cover left after settled
   claims. Each check names the wording section (`clause`). agent-service `/agent/policies/:id/coverage` adds the
   governing clause text from the product wording (vector search in the caller's visible documents) and a plain
   explanation. The AI claim assessment uses the same check: NOT_COVERED blocks APPROVE; PARTLY_COVERED caps the amount.
2. **Policy verification** — every schedule prints a verification code = HMAC(secret, policy number), 10 characters
   from an unambiguous alphabet. `GET /documents/verify` is public, rate-limited, gives the same answer for wrong codes
   and unknown policies, and returns the LIVE status (an old PDF of a cancelled policy shows CANCELLED) with a masked
   holder name and no amounts.
3. **Document validation reports** — every KYC and claim upload has a report in document-service
   (`document_validations`): upload-time checks (real file type, password protection, the same file used by another
   customer or on another claim) merged with AI checks sent as `document.validated` (KYC document checks; for claims:
   readable, looks like the declared type, not made with editing software, patient is the claimant). Admins see every
   check; customers see a plain status, never the fraud signals.
4. **KYC rulebook in RAG** — `knowledge/kyc-rules.md` (KYC-1…KYC-12) is indexed with the rest of the knowledge base.
   The KYC verifier cites the governing rule for every finding (vector search restricted to the rulebook, file fallback),
   passes the rules to the model, and stores them with the assessment. Customers' identity documents are NOT indexed.
5. **Quote helper** — `/agent/quotes/:id/explain` explains a quote from the product wording (covered, not covered,
   waiting periods, why this premium, tips) as validated JSON with a rule-based fallback. Prices always come from the
   rating engine; "Compare cover amounts" re-prices three sums insured with it (no AI).

## Consequences
+ Customers learn before uploading anything whether a claim is likely covered, with the clause that decides it.
+ Hospitals and banks can check a policy without calling the insurer; forged schedules fail.
+ Re-used and edited claim files are visible to officers on the document itself.
− Coverage checks are indicative; exclusions that need medical judgement are still decided on the claim.
