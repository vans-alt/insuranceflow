'use strict';
/**
 * API Gateway — single entry point for the frontend and the AI agent.
 *  - Edge authentication (JWT) for every non-public route
 *  - Rate limiting (stricter on /api/agent because LLM calls are expensive)
 *  - Correlation-id propagation (x-request-id)
 *  - Path routing /api/<resource> → <service>/<resource>
 * Holds no state and no database.
 */
const { createService, authenticate } = require('@insure/common');
const { createProxyMiddleware } = require('http-proxy-middleware');
const rateLimit = require('express-rate-limit');
const helmet = require('helmet');
const cors = require('cors');

const { app, logger, start } = createService('api-gateway', { json: false }); // never parse bodies: we stream them

const env = process.env;
const ROUTES = [
  { prefix: '/api/auth', target: env.AUTH_URL, public: true }, // auth-service protects /me itself
  { prefix: '/api/products', target: env.QUOTE_URL, public: true },
  { prefix: '/api/quotes', target: env.QUOTE_URL },
  { prefix: '/api/customers', target: env.CUSTOMER_URL },
  { prefix: '/api/policies', target: env.POLICY_URL },
  { prefix: '/api/claims', target: env.CLAIMS_URL },
  { prefix: '/api/payments', target: env.PAYMENT_URL },
  { prefix: '/api/notifications', target: env.NOTIFICATION_URL },
  { prefix: '/api/fraud', target: env.FRAUD_URL },
  // Public policy verification (hospitals/banks, no login). Must come BEFORE /api/documents, which needs a token.
  { prefix: '/api/documents/verify', target: env.DOCUMENT_URL, public: true },
  { prefix: '/api/documents', target: env.DOCUMENT_URL, timeoutMs: 60_000 }, // PDF downloads stream through
  { prefix: '/api/agent', target: env.AGENT_URL, timeoutMs: 300_000 }, // local models (Ollama on CPU) can be slow
];

app.use(helmet());
app.use(cors({ origin: env.CORS_ORIGIN ? env.CORS_ORIGIN.split(',') : true }));
app.use('/api', rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: 'draft-7', legacyHeaders: false }));
app.use('/api/agent', rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: 'draft-7', legacyHeaders: false }));

// Aggregated health of all downstream services
app.get('/api/health', async (_req, res) => {
  const targets = [...new Map(ROUTES.map((r) => [r.target, r.prefix])).entries()];
  const results = await Promise.all(
    targets.map(async ([url, prefix]) => {
      try {
        const r = await fetch(`${url}/health`, { signal: AbortSignal.timeout(2000) });
        return { route: prefix, status: r.ok ? 'up' : 'down' };
      } catch {
        return { route: prefix, status: 'down' };
      }
    }),
  );
  const allUp = results.every((r) => r.status === 'up');
  res.status(allUp ? 200 : 207).json({ gateway: 'up', services: results });
});

for (const route of ROUTES) {
  if (!route.target) {
    logger.warn(`no target configured for ${route.prefix}`);
    continue;
  }
  const guards = route.public ? [] : [authenticate];
  app.use(
    route.prefix,
    ...guards,
    createProxyMiddleware({
      target: route.target,
      changeOrigin: true,
      proxyTimeout: route.timeoutMs || 15_000,
      // /api/claims/123 → /claims/123 on the claims-service
      pathRewrite: (_path, req) => req.originalUrl.replace(/^\/api/, ''),
      on: {
        proxyReq: (proxyReq, req) => proxyReq.setHeader('x-request-id', req.id),
        error: (err, req, res) => {
          logger.error('proxy error', { route: route.prefix, error: err.message, requestId: req.id });
          if (!res.headersSent) {
            res.writeHead(502, { 'content-type': 'application/json' });
          }
          res.end(JSON.stringify({ error: { code: 'BAD_GATEWAY', message: 'Upstream service unavailable', requestId: req.id } }));
        },
      },
    }),
  );
}

start(Number(env.PORT) || 8080);