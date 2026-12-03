# notification-service — MongoDB `notification_db.notifications`
Pure event consumer + read API. To notify on a new event, add a template in `src/templates.js` — subscriptions are derived from its keys.
- `_id` = event id → duplicate deliveries are no-ops.
- Channels are adapters (`IN_APP`, `EMAIL` mock). Add SMS/WhatsApp as a new adapter.
- TTL index: 1 year retention.
Endpoints: `GET /notifications`, `PATCH /notifications/:id/read`, `POST /notifications/read-all`.
