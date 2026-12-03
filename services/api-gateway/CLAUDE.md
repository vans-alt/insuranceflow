# api-gateway
Stateless edge. **No database, no business logic.**
- `ROUTES` table maps `/api/<prefix>` → service URL; path is rewritten by stripping `/api`.
- JWT verified here for non-public routes (`/api/auth`, `/api/products` are public). Services verify again.
- Rate limits: 300/min global, 20/min on `/api/agent`.
- `GET /api/health` aggregates `/health` of every downstream.
- Never parse bodies here (`json: false`) — bodies are streamed to services.
