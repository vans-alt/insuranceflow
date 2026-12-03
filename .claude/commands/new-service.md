---
description: Scaffold a new Node microservice wired into compose, gateway and docs
argument-hint: <service-name> <database> <port>
---

Create a new microservice `$1` backed by `$2` on port `$3`. Load the `backend-service` and `database-per-service` skills first.

1. `services/$1/package.json` depending on `"@insure/common": "file:../../libs/common"` plus the `$2` driver.
2. `services/$1/src/index.js` following the anatomy in the backend-service skill (createService, retry, migrate, bus, start).
3. `services/$1/CLAUDE.md` — purpose, DB, owned data, endpoints, events consumed/published (copy an existing one's shape).
4. `docker-compose.yml`: a service entry using `<<: *node-service` with `args: { SERVICE: $1 }`, env, and a `$2` container with a healthcheck if new.
5. `services/api-gateway/src/index.js`: add a `ROUTES` entry and the `*_URL` env var.
6. `docs/architecture.md` table + diagram, `docs/events.md` for any new events, root `CLAUDE.md` map table.
7. Run `node --check` on new files and `make test`.

Report the files created and anything the user must decide (e.g. which events the service should own).
