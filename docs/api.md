# API reference (via gateway, base `/api`)

All non-public routes need `Authorization: Bearer <accessToken>`. Errors: `{ "error": { code, message, details?, requestId } }`.

## auth-service
| Method | Path | Role | Body / notes |
|---|---|---|---|
| POST | /auth/register | public | `{ fullName, email, password }` → tokens + user (role CLIENT) |
| POST | /auth/login | public | `{ email, password }` → `{ accessToken, refreshToken, user }` |
| POST | /auth/refresh | public | `{ refreshToken }` (rotated) |
| POST | /auth/logout | public | `{ refreshToken }` |
| GET | /auth/me | any | |
| GET | /auth/users | ADMIN | |

## quote-service
| Method | Path | Role | Notes |
|---|---|---|---|
| GET | /products | public | catalogue |
| GET | /products/:code | public | |
| POST | /quotes | any | `{ productCode, sumInsured, termMonths, applicant?{age,smoker,preExistingConditions}, vehicle?{year,registrationNumber,noClaimBonusPercent}, destination? }` |
| GET | /quotes | any | my last 20 quotes |
| GET | /quotes/:id | owner/ADMIN | |

## customer-service
| Method | Path | Role | Notes |
|---|---|---|---|
| GET / PUT | /customers/me | any | profile (partial update) |
| POST | /customers/me/kyc | CLIENT | `{ documentType: PAN\|AADHAAR\|PASSPORT\|DRIVING_LICENSE, documentNumber, documentId }` (upload first via `POST /documents/kyc`). 422 if the number format/checksum is invalid or the profile has no name/DOB; 409 if already pending/verified or the document is linked to another customer. Triggers AI verification |
| GET | /customers?q=&kycStatus=&limit=&offset= | ADMIN | items include `kyc.ai` (the AI assessment) |
| GET | /customers/:id | owner/ADMIN | ADMIN: full `kyc.ai {recommendation, confidence, checks[], history, summary, decision}` + `kycHistory`; CLIENT: `kyc.status` + `kyc.message` only |
| PATCH | /customers/:id/kyc | ADMIN | `{ status: VERIFIED\|REJECTED, note? }` — decide a PENDING KYC, or override an earlier decision (note required) |
| POST | /customers/:id/kyc/reassess | ADMIN | re-run the AI verification for a PENDING KYC |

## policy-service
| Method | Path | Role | Notes |
|---|---|---|---|
| POST | /policies | CLIENT | `{ quoteId }` → underwriting: low risk → PENDING_PAYMENT, otherwise PENDING_UNDERWRITING. 409 `KYC_REQUIRED` until KYC is VERIFIED |
| GET | /policies?status=&customerId= | own / ADMIN all | `status=PENDING_UNDERWRITING` is the underwriter queue |
| GET | /policies/:idOrNumber | owner/ADMIN | includes `history`; `underwriting` (ADMIN: score, riskLevel, cityTier, factors[], recommendation, decision; CLIENT: `{ decision: APPROVED\|IN_REVIEW\|DECLINED }`) |
| POST | /policies/:id/coverage-check | owner/ADMIN | `{ claimType, incidentDate, amount, cause?: ACCIDENT\|ILLNESS\|OTHER, condition?, preExisting? }` → `{ verdict: COVERED\|PARTLY_COVERED\|NOT_COVERED, checks[{code, label, status, detail, clause}], remainingCover, maxPayable }` (indicative) |
| POST | /policies/:id/underwriting | ADMIN | `{ decision: APPROVE\|DECLINE, note }` on a PENDING_UNDERWRITING application |
| POST | /policies/:id/cancel | owner/ADMIN | `{ reason }` |

## claims-service
| Method | Path | Role | Notes |
|---|---|---|---|
| POST | /claims | CLIENT | `{ policyId, claimType, amount, incidentDate, description }` |
| GET | /claims | CLIENT own · ADMIN `?status=` or `?customerId=` (claim history) | |
| GET | /claims/:id | owner/ADMIN | includes `timeline`. ADMIN also gets fraud fields + `aiAssessment {recommendation, confidence, suggestedAmount, summary, factors[], missingDocuments[], questionsForCustomer[], inputs, model, assessedAt}`; CLIENT gets only `aiPrecheck {status: DOCUMENTS_NEEDED\|DOCUMENTS_COMPLETE, missingDocuments[], questionsForCustomer[], checkedAt}` |
| POST | /claims/:id/decision | ADMIN | `{ decision: APPROVED\|REJECTED, approvedAmount?, note }`. Approving needs the customer's KYC VERIFIED (409 `KYC_NOT_VERIFIED`). Above ₹5 lakh (`approvalTier: TIER_3`) the first APPROVED returns 202 `{ awaitingSecondApproval }`; the second must come from a different admin (409 `SECOND_APPROVER_REQUIRED`) |

## payment-service
| Method | Path | Role | Notes |
|---|---|---|---|
| GET | /payments/invoices | own / ADMIN all | |
| POST | /payments/invoices/:id/pay | CLIENT | header `Idempotency-Key`; `{ method: UPI\|CARD\|NETBANKING }` |
| GET | /payments/transactions | own / ADMIN all | |

## notification-service
| Method | Path | Role | Notes |
|---|---|---|---|
| GET | /notifications?unread=true | any | `{ items, unread }` |
| PATCH | /notifications/:id/read | any | |
| POST | /notifications/read-all | any | |

## fraud-service (ADMIN)
| Method | Path | Returns |
|---|---|---|
| GET | /fraud/claims/:claimId | score, flags, reasons, riskBand |
| GET | /fraud/customers/:id/network | `{ nodes, links }` up to 3 hops |

## document-service
| Method | Path | Role | Notes |
|---|---|---|---|
| GET | /documents?docType=&policyId=&claimId=&customerId=&limit=&offset= | any | client: own + PUBLIC; admin: all (`customerId` filter) → `{ items, total }`, each with `downloadPath` |
| GET | /documents/:id | owner/ADMIN (PRIVATE) · any (PUBLIC) | metadata |
| GET | /documents/:id/download | owner/ADMIN (PRIVATE) · any (PUBLIC) | streams the file (PDF/JPEG/PNG) from Azure Blob Storage |
| GET | /documents/evidence-categories | any | `[{ code, label }]` for the claim upload form |
| GET | /documents/verify?policyNumber=&code= | **public** | policy document verification (code printed on every schedule). Live status, masked holder name; same answer for wrong code and unknown policy; 20 requests/min per IP |
| GET | /documents/:id/validation | owner/ADMIN | validation report of an uploaded document: ADMIN `{ status, checks[], aiChecked }`, owner `{ status, message }`. Status: VALID \| PENDING \| NEEDS_REVIEW \| SUSPICIOUS \| INVALID. Lists and uploads include `validation` too |
| POST | /documents/kyc?documentType=&filename= | CLIENT | raw identity document (PDF/JPEG/PNG ≤ 10 MB), stored PRIVATE, never indexed → 201 document (use its `id` in `POST /customers/me/kyc`) |
| POST | /documents/claims/:claimId/evidence?category=&filename= | claim owner/ADMIN | raw file body (PDF/JPEG/PNG, ≤ 10 MB, ≤ 15 per claim, claim must be SUBMITTED/UNDER_REVIEW) → 201 document; triggers AI re-assessment |
| POST | /documents/import `{ prefix? }` | ADMIN | register PDFs you uploaded to the Blob container (any folder except `wordings/`, `customers/`) → `{ imported, count }`; also runs on boot and every `IMPORT_INTERVAL_MIN` |
| POST | /documents/wordings/publish | ADMIN | re-render product wordings → `{ results: [{productCode, version, changed}] }` |
| POST | /documents/policies/:policyId/regenerate | owner/ADMIN | re-render the policy schedule (no new version if nothing changed) |

## agent-service
| Method | Path | Role | Notes |
|---|---|---|---|
| POST | /agent/chat | any | `{ message, session_id? }` → `{ session_id, reply, pending_actions[], sources[], trace[], usage }` |
| POST | /agent/actions/:id/confirm | owner | executes the exact approved tool call |
| POST | /agent/actions/:id/reject | owner | |
| GET | /agent/sessions/:id | owner | transcript + summary |
| POST | /agent/claims/:id/assess | owner/ADMIN | run the AI claim check now. ADMIN → full `claim.assessed` payload; CLIENT → `{ claimId, missingDocuments[], questionsForCustomer[], assessedAt }`; 409 if already decided |
| POST | /agent/policies/:id/coverage | owner/ADMIN | coverage check (policy-service rules) + the governing policy-wording clause per check (RAG) + plain explanation |
| POST | /agent/quotes/:id/explain | owner/ADMIN | quote explained in plain words from the product wording: `{ summary, covered[], not_covered[], waiting_periods[], premium_explained, tips[], sources[] }` |
| GET | /agent/llm/validate?live=true | ADMIN | LLM resource validation: endpoint/key/deployment/limits; `live` adds reachability, latency and strict-JSON checks → `{ status: OK\|DEGRADED\|DOWN, checks[] }` |
| GET | /agent/audit?outcome=&limit= | ADMIN | AI audit trail: tool calls, blocked prompts (`BLOCKED`), withheld records (`DENIED_RECORD`), background KYC/claim reads |
| POST | /agent/knowledge/reindex | ADMIN | re-indexes `knowledge/*.md` and backfills document-service PDFs |

## gateway
`GET /api/health` → status of every downstream service.
