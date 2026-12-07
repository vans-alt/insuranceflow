# customer-service — MongoDB `customer_db.customers`
`_id` = auth user id. Profile, address, nominees (shares must total 100), KYC.
- KYC: raw document number is NEVER stored — only `documentNumberMasked` + `kycHash` (sha256 "TYPE:NUMBER"; dedupe across
  customers and document matching by the AI verifier). Typed numbers are format-checked in `src/idFormats.js` (Verhoeff for Aadhaar).
- KYC states: NOT_SUBMITTED → PENDING → VERIFIED | REJECTED. Submission requires an uploaded document (`documentId`) and a
  profile with name + DOB, and publishes `customer.kyc_submitted`. The agent answers with `kyc.assessed`; `src/kycPolicy.js`
  decides: auto-VERIFY (all checks pass, clean history), auto-REJECT (hard evidence only), else REFER to a KYC officer.
  Officers decide PENDING ones and can override any decision with a note (history kept in `kycHistory`). See ADR-0006.
- Clients get `clientDto` (status + plain message); never `kyc.ai` or `kycHistory`.
Endpoints: `GET/PUT /customers/me`, `POST /customers/me/kyc`, `GET /customers` (admin), `GET /customers/:id`,
`PATCH /customers/:id/kyc` (admin), `POST /customers/:id/kyc/reassess` (admin).
Consumes: `user.registered`, `kyc.assessed` (ONE subscribe call — dispatch by type). Publishes: `customer.updated`,
`customer.kyc_submitted`, `customer.kyc_updated`. Tests: `node --test tests/*.test.js`.
