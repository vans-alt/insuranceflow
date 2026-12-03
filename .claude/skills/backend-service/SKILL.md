---
name: backend-service
description: Create or modify a Node.js microservice in services/ — routes, validation, auth checks, events, inter-service calls. Use when adding an endpoint, a new service, a new event, or changing business logic in any Node service.
---

# Backend microservice skill

## Anatomy of a service (copy this shape)
```js
const { createService, EventBus, authenticate, authorize, validate, asyncHandler,
        AppError, assertOwnerOrAdmin, serviceClient, retry, ROLES, z } = require('@insure/common');
const { app, logger, start } = createService('x-service');   // json, request-id, access log, /health
const bus = new EventBus('x-service', logger);

app.use('/things', authenticate);                             // 1. authenticate every non-public route
app.post('/things', authorize(ROLES.CLIENT), validate(schema), asyncHandler(async (req, res) => {
  assertOwnerOrAdmin(req.user, ownerId);                       // 2. ownership on every read/write
  ...                                                          // 3. throw new AppError(status, msg, CODE)
  bus.publish('thing.created', {...}, { correlationId: req.id });
  res.status(201).json(dto);
}));

(async () => {
  await retry(() => db.connect(), { logger, label: 'db' });    // 4. wait for the DB
  await migrate();                                             // 5. idempotent schema
  await bus.connect();
  await bus.subscribe(['other.event'], handler);               // 6. idempotent consumer
  start(Number(process.env.PORT) || 40xx);
})();
```

## Checklist for any change
- [ ] zod schema on body/query; `.strict()` behaviour by default (unknown keys stripped).
- [ ] `authenticate` + role/ownership check. CLIENT sees only own data; ADMIN sees all.
- [ ] Errors: 400 validation · 401 auth · 403 forbidden · 404 · 409 state conflict · 422 business rule · 5xx never leaks internals.
- [ ] State changes are transactional (SQL `FOR UPDATE`, Cassandra logged batch, Redis `MULTI`/`SET NX`).
- [ ] Publishing an event? Add it to `docs/events.md` (name `<aggregate>.<past-tense-verb>`, payload fields).
- [ ] Consuming an event? Handler must be safe to run twice. Throwing sends the message to `<service>.dlq`.
- [ ] Calling another service? `serviceClient(URL)` and pass `{ req }` so the user's token + request id propagate.
- [ ] If the agent should use it, add a tool in `services/agent-service/harness/tools.py` (see agent-harness skill).
- [ ] Add env vars to `docker-compose.yml` and `.env.example`.
- [ ] Update the service's `CLAUDE.md` if you changed its contract.

## New service
Use the `/new-service` command. It wires the Dockerfile arg, compose entry, gateway route and docs.
