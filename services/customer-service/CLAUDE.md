# customer-service — MongoDB `customer_db.customers`
`_id` = auth user id. Profile, address, nominees (shares must total 100), KYC.
- KYC: raw document number is NEVER stored — only `documentNumberMasked` + `kycHash` (dedupe across customers).
- KYC states: NOT_SUBMITTED → PENDING → VERIFIED | REJECTED (admin decides via PATCH).
Endpoints: `GET/PUT /customers/me`, `POST /customers/me/kyc`, `GET /customers` (admin search), `GET /customers/:id`, `PATCH /customers/:id/kyc` (admin).
Consumes: `user.registered` (upsert profile). Publishes: `customer.updated`, `customer.kyc_updated`.
