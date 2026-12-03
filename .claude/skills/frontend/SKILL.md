---
name: frontend
description: Build or change InsureFlow React UI — client portal, admin console, or the Ira agent chat widget. Use for any work under frontend/ (pages, components, styles, API calls from the browser).
---

# Frontend skill — InsureFlow React app

## Stack & layout
- React 18 + Vite + react-router 6. Plain CSS in `src/styles.css` with design tokens (`--brand`, `--ink`, `--accent`, status colours). No UI library, no Tailwind.
- `src/api/client.js` — the ONLY place that calls `fetch`. Adds the bearer token, refreshes on 401, throws `ApiError`. Use `api(path, { method, body, headers })`.
- `src/hooks/useApi.js` — fetch-on-mount with `{ data, error, loading, reload }`. Call `reload()` after a mutation.
- `src/auth/AuthContext.jsx` — `useAuth()` → `{ user, login, register, logout }`. `user.role` is `CLIENT` or `ADMIN`.
- `src/components/ui.jsx` — `Badge`, `Card`, `Stat`, `PageHeader`, `Field`, `Empty`, `ErrorNote`, `Loading`. Reuse these before writing new markup.
- Routes in `src/App.jsx`. Client pages under `/app/*` (`pages/client/`), admin under `/admin/*` (`pages/admin/`). Wrap every route in `<RequireRole role=...>`.

## Recipe: add a page
1. Create `src/pages/<role>/<Name>.jsx`; start with `<PageHeader title=… />`.
2. Read data with `useApi('/resource')`; write with `await api('/resource', { method: 'POST', body })` then `reload()`.
3. Show errors with `<ErrorNote error={…} />`, empty states with `<Empty>`.
4. Register the route in `App.jsx` and the nav item in `components/Layout.jsx` (`NAV[role]`).
5. `npm run build` must pass.

## Rules
- **Money**: format with `inr()` from `api/client.js` (Indian grouping ₹1,25,000). Dates with `day()`.
- **Status**: always render statuses with `<Badge value={status} />` — add new statuses to the `TONE` map in `ui.jsx`.
- **Payments** must send an `Idempotency-Key` header (see `Payments.jsx`). Never retry a payment POST without the same key.
- **Never** show fraud scores/flags on client pages. Admin-only data stays in `pages/admin/`.
- **Never** decide permissions in the UI alone — hiding a button is UX, the service enforces access.
- Agent chat (`components/AgentChat.jsx`): WRITE actions arrive as `pending_actions` and MUST render as Confirm/Cancel cards that call `/agent/actions/{id}/confirm|reject`. Never auto-confirm.
- Accessibility: every input inside `<Field label=…>`, buttons have text, colour is never the only signal (badges have text).

## API surface (through the gateway, prefix /api)
`/auth/*` · `/products` (public) · `/quotes` · `/customers/me` · `/policies` · `/claims` · `/payments/invoices|transactions` · `/notifications` · `/fraud/*` (admin) · `/agent/chat` · `/health`
Full reference: `docs/api.md`.
