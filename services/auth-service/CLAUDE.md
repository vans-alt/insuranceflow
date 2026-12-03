# auth-service — PostgreSQL `auth_db`
Owns: `users`, `refresh_tokens`. Only service that knows passwords (bcrypt cost 12).
- Access token: JWT HS256, 1h, claims `{sub, role, email, name}`, issuer `insure-auth`.
- Refresh token: random 48 bytes, stored as SHA-256, **rotated** on every use, 7 days.
- Register always creates `CLIENT`. `ADMIN` is seeded from `ADMIN_EMAIL`/`ADMIN_PASSWORD`.
- Same error for wrong email vs wrong password (no enumeration).
Endpoints: `POST /auth/register|login|refresh|logout`, `GET /auth/me`, `GET /auth/users` (admin).
Publishes: `user.registered`.
