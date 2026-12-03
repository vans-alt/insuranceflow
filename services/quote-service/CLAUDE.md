# quote-service — Redis
Product catalogue (`src/products.js`) + pure rating engine (`src/premium.js`, unit tested).
- Quote stored at `quote:{id}` with 15-day TTL; `quote:{id}:converted` SET NX ensures one policy per quote.
- `POST /quotes/:id/convert` / `DELETE …/convert` are the saga lock/compensation used by policy-service.
- Premium = SI/1000 × baseRate × years × Π factors, + 18% GST. Change rates → update tests in `tests/premium.test.js`.
Endpoints: `GET /products`, `GET /products/:code` (public), `POST /quotes`, `GET /quotes`, `GET /quotes/:id`.
No events.
