'use strict';
/**
 * @insure/common — the shared kernel every Node service uses.
 *
 * Contains ONLY cross-cutting technical concerns (never business logic):
 *   bootstrap · logging · errors · auth (JWT) · validation · events · http client · retry
 *
 * Services import `express` and `z` from here so there is exactly one copy in the process.
 */
const { randomUUID } = require('node:crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const amqp = require('amqplib');
const { z } = require('zod');

// ─────────────────────────────── logging ───────────────────────────────
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
function createLogger(service) {
  const min = LEVELS[process.env.LOG_LEVEL || 'info'] ?? 20;
  const log = (level) => (msg, extra = {}) => {
    if (LEVELS[level] < min) return;
    const line = JSON.stringify({ ts: new Date().toISOString(), level, service, msg, ...extra });
    (level === 'error' ? console.error : console.log)(line);
  };
  return { debug: log('debug'), info: log('info'), warn: log('warn'), error: log('error') };
}

// ─────────────────────────────── errors ────────────────────────────────
class AppError extends Error {
  constructor(status, message, code = 'ERROR', details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function errorHandler(logger) {
  // eslint-disable-next-line no-unused-vars
  return (err, req, res, _next) => {
    const status = err.status || 500;
    if (status >= 500) logger.error(err.message, { stack: err.stack, requestId: req.id });
    res.status(status).json({
      error: {
        code: err.code || 'INTERNAL',
        message: status >= 500 ? 'Internal server error' : err.message,
        details: err.details,
        requestId: req.id,
      },
    });
  };
}

// ─────────────────────────────── retry ─────────────────────────────────
async function retry(fn, { retries = 30, delayMs = 2000, logger, label = 'dependency' } = {}) {
  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      logger?.warn(`${label} not ready (attempt ${attempt}/${retries})`, { error: err.message });
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw lastErr;
}

// ─────────────────────────────── auth ──────────────────────────────────
const ROLES = Object.freeze({ CLIENT: 'CLIENT', ADMIN: 'ADMIN' });
const ISSUER = 'insure-auth';

function jwtSecret() {
  const s = process.env.JWT_SECRET;
  if (!s) throw new Error('JWT_SECRET is not set');
  return s;
}
function signToken(payload, opts = {}) {
  return jwt.sign(payload, jwtSecret(), { expiresIn: process.env.JWT_EXPIRES_IN || '1h', issuer: ISSUER, ...opts });
}
function verifyToken(token) {
  return jwt.verify(token, jwtSecret(), { issuer: ISSUER });
}
function authenticate(req, _res, next) {
  const [scheme, token] = (req.headers.authorization || '').split(' ');
  if (scheme !== 'Bearer' || !token) return next(new AppError(401, 'Missing bearer token', 'UNAUTHENTICATED'));
  try {
    const c = verifyToken(token);
    // `actor` is set when the AI agent calls on behalf of a user — useful for audit trails.
    req.user = { id: c.sub, role: c.role, email: c.email, name: c.name };
    req.actor = req.headers['x-actor'] === 'ai-agent' ? 'ai-agent' : 'user';
    req.token = token;
    return next();
  } catch {
    return next(new AppError(401, 'Invalid or expired token', 'UNAUTHENTICATED'));
  }
}
const authorize = (...roles) => (req, _res, next) =>
  roles.includes(req.user?.role) ? next() : next(new AppError(403, 'Forbidden', 'FORBIDDEN'));

function assertOwnerOrAdmin(user, ownerId) {
  if (user.role !== ROLES.ADMIN && user.id !== ownerId) throw new AppError(403, 'Forbidden', 'FORBIDDEN');
}
/** Short-lived token for service-to-service calls triggered by events (no end-user in the loop). */
function systemToken(service) {
  return signToken({ sub: `svc:${service}`, role: ROLES.ADMIN, name: service }, { expiresIn: '2m' });
}

// ───────────────────────────── validation ──────────────────────────────
const validate = (schema, source = 'body') => (req, _res, next) => {
  const r = schema.safeParse(req[source]);
  if (!r.success) return next(new AppError(400, 'Validation failed', 'VALIDATION', r.error.flatten()));
  req[source] = r.data;
  return next();
};
const pagination = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

// ───────────────────────────── http client ─────────────────────────────
const PASS_THROUGH = new Set([400, 401, 403, 404, 409, 422]);
function serviceClient(baseUrl, { timeoutMs = 5000 } = {}) {
  return async function call(path, { method = 'GET', body, req, token } = {}) {
    const headers = { 'content-type': 'application/json' };
    const t = token || req?.token;
    if (t) headers.authorization = `Bearer ${t}`;
    if (req?.id) headers['x-request-id'] = req.id;
    if (req?.actor) headers['x-actor'] = req.actor;
    let res;
    try {
      res = await fetch(baseUrl + path, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new AppError(503, `Upstream unavailable: ${err.message}`, 'UPSTREAM_UNAVAILABLE');
    }
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    if (!res.ok) {
      const status = PASS_THROUGH.has(res.status) ? res.status : 502;
      throw new AppError(status, data?.error?.message || `Upstream error ${res.status}`, data?.error?.code || 'UPSTREAM_ERROR');
    }
    return data;
  };
}

// ─────────────────────────────── events ────────────────────────────────
const EXCHANGE = 'insurance.events';
const DLX = 'insurance.dlx';

/**
 * Event envelope (see docs/events.md):
 *   { id, type, source, occurredAt, correlationId, data }
 * Consumers MUST be idempotent — RabbitMQ gives at-least-once delivery.
 */
class EventBus {
  constructor(service, logger, url = process.env.RABBITMQ_URL) {
    this.service = service;
    this.logger = logger;
    this.url = url;
  }

  async connect() {
    this.conn = await retry(() => amqp.connect(this.url), { logger: this.logger, label: 'rabbitmq' });
    this.ch = await this.conn.createChannel();
    await this.ch.assertExchange(EXCHANGE, 'topic', { durable: true });
    await this.ch.assertExchange(DLX, 'direct', { durable: true });
    this.conn.on('close', () => {
      this.logger.error('rabbitmq connection closed — exiting so the orchestrator restarts us');
      process.exit(1);
    });
    return this;
  }

  publish(type, data, { correlationId } = {}) {
    const evt = {
      id: randomUUID(),
      type,
      source: this.service,
      occurredAt: new Date().toISOString(),
      correlationId: correlationId || randomUUID(),
      data,
    };
    this.ch.publish(EXCHANGE, type, Buffer.from(JSON.stringify(evt)), {
      persistent: true,
      contentType: 'application/json',
      messageId: evt.id,
      type,
    });
    this.logger.info('event.published', { type, eventId: evt.id });
    return evt;
  }

  async subscribe(patterns, handler) {
    const queue = `${this.service}.events`;
    const dlq = `${this.service}.dlq`;
    await this.ch.assertQueue(dlq, { durable: true });
    await this.ch.bindQueue(dlq, DLX, dlq);
    await this.ch.assertQueue(queue, { durable: true, deadLetterExchange: DLX, deadLetterRoutingKey: dlq });
    for (const p of patterns) await this.ch.bindQueue(queue, EXCHANGE, p);
    await this.ch.prefetch(10);
    await this.ch.consume(queue, async (msg) => {
      if (!msg) return;
      let evt;
      try {
        evt = JSON.parse(msg.content.toString());
        await handler(evt);
        this.ch.ack(msg);
      } catch (err) {
        this.logger.error('event.failed → DLQ', { type: evt?.type, eventId: evt?.id, error: err.message });
        this.ch.nack(msg, false, false); // dead-letter it; never hot-loop
      }
    });
    this.logger.info('subscribed', { queue, patterns });
  }
}

// ───────────────────────────── bootstrap ───────────────────────────────
function requestContext(req, res, next) {
  req.id = req.headers['x-request-id'] || randomUUID();
  res.setHeader('x-request-id', req.id);
  next();
}

function createService(name, { json = true } = {}) {
  const app = express();
  const logger = createLogger(name);
  app.disable('x-powered-by');
  app.use(requestContext);
  if (json) app.use(express.json({ limit: '1mb' }));
  app.use((req, res, next) => {
    if (req.path === '/health') return next();
    const started = Date.now();
    res.on('finish', () =>
      logger.info('http', { method: req.method, path: req.originalUrl, status: res.statusCode, ms: Date.now() - started, requestId: req.id }),
    );
    return next();
  });
  app.get('/health', (_req, res) => res.json({ status: 'ok', service: name, ts: new Date().toISOString() }));

  function start(port) {
    app.use((_req, _res, next) => next(new AppError(404, 'Route not found', 'NOT_FOUND')));
    app.use(errorHandler(logger));
    const server = app.listen(port, () => logger.info(`listening on :${port}`));
    const shutdown = () => {
      logger.info('shutting down');
      server.close(() => process.exit(0));
    };
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
    return server;
  }
  return { app, logger, start };
}

module.exports = {
  express,
  z,
  createService,
  createLogger,
  AppError,
  asyncHandler,
  errorHandler,
  retry,
  ROLES,
  signToken,
  verifyToken,
  authenticate,
  authorize,
  assertOwnerOrAdmin,
  systemToken,
  validate,
  pagination,
  serviceClient,
  EventBus,
};
