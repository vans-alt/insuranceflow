# fraud-service — Neo4j
Graph: `(:Customer)-[:OWNS]->(:Policy)<-[:AGAINST]-(:Claim)<-[:FILED]-(:Customer)`, `(:Customer)-[:HAS_PHONE]->(:Phone)`.
Rules are pure and explainable (`src/rules.js`, unit tested): every point has a named flag + reason.
Bands: LOW < 30 ≤ MEDIUM < 60 ≤ HIGH. Scores are advisory — a human (admin) always decides.
Endpoints (ADMIN only): `GET /fraud/claims/:claimId`, `GET /fraud/customers/:id/network`.
Consumes: `claim.filed`, `customer.updated`. Publishes: `fraud.scored`.
