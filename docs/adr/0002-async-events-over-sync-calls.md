# ADR-0002: Events by default, synchronous HTTP only for immediate validation

**Status:** Accepted

## Decision
Use RabbitMQ topic exchange `insurance.events` for all state propagation (policy activation, invoicing,
fraud scoring, payouts, notifications). Synchronous HTTP is allowed only when the caller must reject a
request immediately (policy-service validating a quote; claims-service validating a policy) and is limited
to one hop with a 5 s timeout.

## Consequences
+ Producers don't know their consumers; adding notification or analytics needs no producer change.
+ A slow or down consumer doesn't fail the user request.
− At-least-once delivery → every consumer must be idempotent (strategies in `docs/events.md`).
− Publish happens after DB commit without an outbox → a crash between commit and publish can drop an event. Next step: transactional outbox per service.
