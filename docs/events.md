# Event catalogue

Exchange `insurance.events` (topic, durable). Each service consumes from its own durable queue
`<service>.events`; failed messages are dead-lettered to `<service>.dlq`.

Envelope:
```json
{ "id": "uuid", "type": "claim.filed", "source": "claims-service",
  "occurredAt": "ISO-8601", "correlationId": "request id that started the flow", "data": { } }
```
Naming: `<aggregate>.<past-tense-verb>`. Payloads are additive-only (never remove/rename a field).

| Event | Producer | Consumers | data |
|---|---|---|---|
| `user.registered` | auth | customer, notification | userId, email, fullName |
| `customer.updated` | customer | fraud | customerId, phone, city |
| `customer.kyc_updated` | customer | notification | customerId, status, note |
| `policy.created` | policy | payment, notification | policyId, policyNumber, customerId, productCode, premium, sumInsured |
| `policy.activated` | policy | notification | policyId, policyNumber, customerId, startDate, endDate |
| `policy.cancelled` | policy | payment, notification | policyId, policyNumber, customerId, reason |
| `payment.completed` | payment | policy, notification | purpose=PREMIUM, invoiceId, policyId, policyNumber, customerId, amount, transactionId |
| `claim.filed` | claims | fraud, notification | claimId, claimNumber, customerId, policyId, policyNumber, productCode, claimType, amount, sumInsured, policyStartDate, incidentDate, filedAt |
| `fraud.scored` | fraud | claims | claimId, score, flags[], reasons[], riskBand |
| `claim.assessed` | agent | claims, notification | claimId, claimNumber, customerId, recommendation (APPROVE \| REVIEW \| REJECT), confidence, suggestedAmount, summary, factors[{factor, finding, impact, evidence}], missingDocuments[], questionsForCustomer[], inputs{evidenceFiles, readableDocuments, priorClaims, kycStatus, fraudRiskBand, wordingClauses}, model, assessedAt, inputHash |
| `claim.approved` | claims | payment, notification | claimId, claimNumber, customerId, policyId, approvedAmount, note, automated (true when straight-through) |
| `claim.rejected` | claims | notification | claimId, claimNumber, customerId, policyId, note |
| `payout.completed` | payment | claims, notification | claimId, claimNumber, customerId, amount, transactionId |
| `document.published` | document | agent, notification | documentId, docKey, version, docType (POLICY_WORDING \| POLICY_SCHEDULE \| CLAIM_DECISION_LETTER \| UPLOADED_DOCUMENT \| CLAIM_EVIDENCE), category (evidence only, e.g. DISCHARGE_SUMMARY), contentType, title, visibility (PUBLIC \| PRIVATE), ownerId (null for PUBLIC), productCode, policyId, policyNumber, claimId, claimNumber, sizeBytes |

`document-service` also **consumes** `policy.activated`, `policy.cancelled`, `claim.approved` and `claim.rejected`
to generate PDFs. `document.published` is emitted only when a document's content actually changes; a new
version supersedes the previous one (the agent retires the old chunks from its vector index).

## Idempotency strategy per consumer
| Consumer | Technique |
|---|---|
| customer ← user.registered | Mongo upsert with `$setOnInsert` |
| payment ← policy.created | `INSERT … ON CONFLICT (policy_id) DO NOTHING` |
| payment ← claim.approved | unique `idempotency_key = payout:{claimId}` |
| policy ← payment.completed | state machine: ACTIVE→ACTIVE is a no-op |
| claims ← fraud.scored / payout.completed | `changeStatus` no-op if already in target status |
| claims ← claim.assessed | ignored unless SUBMITTED/UNDER_REVIEW; same `inputHash`+`assessedAt` → no-op; auto-approval goes through `changeStatus` |
| agent ← fraud.scored / document.published (CLAIM_EVIDENCE) | per-claim lock + `inputHash`: unchanged inputs → no re-assessment, no event |
| fraud ← claim.filed | Cypher `MERGE` on constrained ids |
| notification ← * | event id as Mongo `_id` (duplicate key ignored) |
| document ← policy.* / claim.* | unique `doc_key` + `source_hash` of the render input: same input → no new version, no event |
| agent ← document.published | chunk ids = uuid5(documentId, version, index) → re-delivery overwrites the same points; older versions deleted by `doc_id` filter |
