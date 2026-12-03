---
name: database-per-service
description: Schema or query changes in any service's database (PostgreSQL, MySQL, MongoDB, Redis, Cassandra, Neo4j, Qdrant). Use when adding a table/collection/index, changing a data model, or writing a new query.
---

# Database-per-service skill

| Service | Engine | Why this engine | Migration lives in |
|---|---|---|---|
| auth | PostgreSQL | credentials need ACID + unique constraints | `auth-service/src/db.js` `migrate()` |
| payment | PostgreSQL | money: transactions, row locks, idempotency keys | `payment-service/src/index.js` `migrate()` |
| policy | MySQL | relational lifecycle + history, `FOR UPDATE` transitions | `policy-service/src/db.js` |
| customer | MongoDB | nested, evolving profile docs (addresses, nominees, KYC) | indexes in `index.js` startup |
| notification | MongoDB | high-volume schemaless log, TTL index | indexes in `index.js` startup |
| quote | Redis | short-lived (TTL) quotes, atomic SET NX conversion lock | key design in header comment |
| claims | Cassandra | write-heavy, append-only timeline, always-on during catastrophes | `claims-service/src/db.js` SCHEMA |
| fraud | Neo4j | fraud rings are graph patterns (shared phones/garages/hospitals) | constraints at startup |
| document | PostgreSQL + Azure Blob Storage | registry needs unique `doc_key` + transactions; PDFs belong in object storage | `document-service/src/db.js` `migrate()` |
| agent | Qdrant (+SQLite) | vector search for RAG (payload `visibility`/`owner_id` indexed); SQLite for private agent memory | `rag/store.py`, `harness/memory.py` |

## Rules
- Migrations are **idempotent** (`IF NOT EXISTS`) and run at service start. They must be backwards compatible
  with the previous release (expand → migrate → contract) because services deploy independently.
- **Never** join or query across services' databases. Need another service's data? Call its API or keep a
  local read-model updated from its events.
- **Cassandra**: design tables per query. Changing status touches `claims_by_id`, `claims_by_customer`,
  `claims_by_status` and `claim_events` in ONE logged batch (`changeStatus`). No `ALLOW FILTERING`.
- **Redis**: every key has a TTL. Document new key patterns in the quote-service header comment.
- **MongoDB**: add an index for every new query filter. Use the event id as `_id` for idempotent inserts.
- **Neo4j**: `MERGE` on constrained keys only; parameterise every query (never string-build Cypher).
- **Blob Storage**: only document-service reads/writes the container. Blob paths are namespaced by owner
  (`customers/<ownerId>/…`); never make a container public — downloads go through `GET /documents/:id/download`.
- **Qdrant**: every chunk has `visibility` and (if private) `owner_id`; every search passes the caller's filter.
- **SQL**: parameterised queries only (`$1` in pg, `?` in mysql2). Money is `NUMERIC/DECIMAL`, never float.
