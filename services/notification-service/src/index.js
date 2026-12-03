'use strict';
/**
 * notification-service — turns domain events into customer notifications (in-app + email/SMS adapters).
 * DB: MongoDB (notification_db) — high-volume, schemaless message log with per-user reads.
 * Consumes: every customer-facing event (see templates.js)
 */
const { MongoClient } = require('mongodb');
const { createService, EventBus, authenticate, asyncHandler, AppError, retry } = require('@insure/common');
const { TEMPLATES } = require('./templates');

const { app, logger, start } = createService('notification-service');
const bus = new EventBus('notification-service', logger);
const mongo = new MongoClient(process.env.MONGO_URL);
let notifications;

// Channel adapters — replace console delivery with SES / SNS / Twilio in production.
const channels = {
  IN_APP: async () => {},
  EMAIL: async (n) => logger.info('email.sent (mock)', { to: n.customerId, subject: n.subject }),
};

const toDto = (n) => ({ id: n._id, subject: n.subject, body: n.body, eventType: n.eventType, read: n.read, createdAt: n.createdAt });

app.use('/notifications', authenticate);

app.get('/notifications', asyncHandler(async (req, res) => {
  const filter = { customerId: req.user.id };
  if (req.query.unread === 'true') filter.read = false;
  const items = await notifications.find(filter).sort({ createdAt: -1 }).limit(50).toArray();
  const unread = await notifications.countDocuments({ customerId: req.user.id, read: false });
  res.json({ items: items.map(toDto), unread });
}));

app.patch('/notifications/:id/read', asyncHandler(async (req, res) => {
  const r = await notifications.updateOne({ _id: req.params.id, customerId: req.user.id }, { $set: { read: true } });
  if (!r.matchedCount) throw new AppError(404, 'Notification not found', 'NOT_FOUND');
  res.status(204).end();
}));

app.post('/notifications/read-all', asyncHandler(async (req, res) => {
  await notifications.updateMany({ customerId: req.user.id, read: false }, { $set: { read: true } });
  res.status(204).end();
}));

async function onEvent(evt) {
  const template = TEMPLATES[evt.type];
  if (!template) return;
  const msg = template(evt.data);
  if (!msg) return; // template chose not to notify (e.g. public documents)
  const doc = {
    _id: evt.id, // event id as primary key → duplicate deliveries are ignored (idempotent consumer)
    customerId: msg.to, subject: msg.subject, body: msg.body, eventType: evt.type,
    channels: ['IN_APP', 'EMAIL'], read: false, createdAt: new Date(),
  };
  try {
    await notifications.insertOne(doc);
  } catch (err) {
    if (err.code === 11000) return; // already processed
    throw err;
  }
  await Promise.all(doc.channels.map((c) => channels[c](doc)));
}

(async () => {
  await retry(() => mongo.connect(), { logger, label: 'mongodb' });
  notifications = mongo.db(process.env.MONGO_DB || 'notification_db').collection('notifications');
  await notifications.createIndex({ customerId: 1, createdAt: -1 });
  await notifications.createIndex({ createdAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 365 }); // 1-year retention
  await bus.connect();
  await bus.subscribe(Object.keys(TEMPLATES), onEvent);
  start(Number(process.env.PORT) || 4007);
})().catch((err) => {
  logger.error('fatal startup error', { error: err.message });
  process.exit(1);
});
