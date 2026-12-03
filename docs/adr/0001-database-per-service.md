# ADR-0001: Database per service, polyglot persistence

**Status:** Accepted

## Context
Ten services with very different data shapes and access patterns: credentials, money, nested profiles,
ephemeral quotes, write-heavy claim timelines, relationship-heavy fraud signals, and vector search.

## Decision
Each service owns exactly one datastore that no other service reads or writes. Engines are chosen per
access pattern (see `docs/architecture.md` §2): PostgreSQL, MySQL, MongoDB, Redis, Cassandra, Neo4j, Qdrant.
Other services get data through APIs or by keeping local read-models updated from events.

## Consequences
+ Services deploy, scale and evolve schemas independently; failures are isolated.
+ Each workload uses an engine that fits it (e.g. Cassandra absorbs catastrophe-driven claim spikes).
− No cross-service joins or transactions → sagas (policy purchase) and eventual consistency (claim status).
− Operational cost of 7 engines. Mitigation in production: managed services; in dev, one container per engine with separate databases/users.
