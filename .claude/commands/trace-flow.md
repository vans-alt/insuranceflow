---
description: Explain an end-to-end business flow across services and events
argument-hint: <flow, e.g. "buy policy" or "claim payout">
---

Trace the flow "$ARGUMENTS" through the codebase. Start from the frontend page or agent tool that triggers it,
follow the gateway route, the service handler, every `bus.publish`, and every `bus.subscribe` that reacts —
recursively until the flow ends. Use `docs/events.md` as the index.

Output a mermaid `sequenceDiagram` and a numbered list `step | service | file:line | DB write | event`.
Flag any step that is not idempotent or has no failure handling.
