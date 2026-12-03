# ADR-0003: JWT verified at the gateway *and* in every service; agent uses delegated user tokens

**Status:** Accepted

## Decision
- auth-service issues short-lived (1 h) access JWTs and rotating refresh tokens.
- The gateway rejects unauthenticated traffic early; every service re-verifies the JWT and enforces
  role + ownership (`authorize`, `assertOwnerOrAdmin`). Network position grants nothing.
- The AI agent never has its own privileged credentials. It forwards the end user's token with
  `x-actor: ai-agent`, so its reach equals the user's and audit trails show "user via ai-agent".
- Event-driven service-to-service calls that have no end user use `systemToken()` (2-minute ADMIN token).

## Consequences
+ A compromised or confused agent can't escalate privileges.
− Dev uses a shared HS256 secret. Production: RS256 with a JWKS endpoint so services hold only the public key, plus mTLS between services.
