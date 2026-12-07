# document-service — PostgreSQL `document_db` + Azure Blob Storage
(`document_db` is created by the one-shot `document-db-init` compose service from `infra/postgres/document-db.sql` — `init.sql` is never edited.)
Generates insurance PDFs (pdfkit), stores them in Blob Storage (Azurite locally), and announces them with
`document.published` so the agent can index them for RAG. It is the **only** service that reads or writes the container.

- Tables: `documents` (one row per logical document, keyed by `doc_key`, current `version` + `blob_name`),
  `document_versions` (history; old blobs are kept).
- Doc types: `UPLOADED_DOCUMENT` (your own PDFs placed in the container — imported by `importBlobs()` on boot, every
  `IMPORT_INTERVAL_MIN` and via `POST /documents/import`; PUBLIC unless blob metadata `ownerid` is set; not re-rendered),
  `POLICY_WORDING` (PUBLIC, from `content/wordings/<PRODUCT>.md` on boot),
  `POLICY_SCHEDULE` (PRIVATE, owner = customer), `CLAIM_DECISION_LETTER` (PRIVATE).
- Idempotency: `source_hash` = sha256 of the render model. Same input → no new version and no event.
  `pg_advisory_xact_lock(hashtext(doc_key))` serialises concurrent renders.
- Pure logic lives in `src/model.js` (doc keys, blob paths, render models, markdown parser) and is unit-tested.
  `src/render.js` turns a model into a PDF. **Every section starts with a line `N. Heading`**: the agent's PDF
  chunker depends on it, so keep that contract if you change the layout.
- Blob paths: `wordings/<CODE>/v<n>.pdf`, `customers/<ownerId>/policies/<policyNumber>/schedule-v<n>.pdf`,
  `customers/<ownerId>/claims/<claimNumber>/decision-v<n>.pdf`.
- Data for rendering comes from policy/customer/claims/quote services over HTTP (`systemToken` for event-driven
  work, the caller's token for `regenerate`). Never read their databases.

Endpoints: `GET /documents` (client: own + public · admin: all, `?customerId=`), `GET /documents/:id`,
`GET /documents/:id/download` (streams the PDF; owner or admin for PRIVATE), `POST /documents/wordings/publish` (admin),
`POST /documents/policies/:policyId/regenerate` (owner or admin).
Consumes: `policy.activated`, `policy.cancelled`, `claim.approved`, `claim.rejected`. Publishes: `document.published`.
Env: `DATABASE_URL`, `AZURE_STORAGE_CONNECTION_STRING` *or* `AZURE_STORAGE_ACCOUNT_URL` (managed identity),
`AZURE_STORAGE_CONTAINER`, `POLICY_URL`, `CUSTOMER_URL`, `CLAIMS_URL`, `QUOTE_URL`.
Tests: `npm test` (pure functions + real PDF rendering, no network).

## Verification and validation (ADR-0007)
- Every policy schedule prints a verification code (`verificationCode()` = HMAC of the policy number with
  `DOC_VERIFY_SECRET`/`JWT_SECRET`). `GET /documents/verify` is PUBLIC (mounted before `authenticate`), rate-limited,
  returns live policy status + masked holder name, and never reveals whether a policy number exists.
- Uploads (KYC, claim evidence) get a validation report in `document_validations`: `uploadChecks()` (file type,
  encryption, duplicate file by `source_hash`) merged with agent checks from `document.validated`. `withValidation()`
  attaches it to responses — admins see checks, owners only a status + message.
