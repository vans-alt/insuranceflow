'use strict';
/**
 * auth-service — identity, credentials and token issuance.
 * DB: PostgreSQL (auth_db) — strong consistency + unique constraints for credentials.
 * Publishes: user.registered
 */
const { randomUUID, randomBytes, createHash } = require('node:crypto');
const bcrypt = require('bcryptjs');
const {
  createService, EventBus, authenticate, authorize, validate, asyncHandler,
  AppError, signToken, retry, ROLES, z,
} = require('@insure/common');
const { pool, migrate } = require('./db');

const { app, logger, start } = createService('auth-service');
const bus = new EventBus('auth-service', logger);

const REFRESH_TTL_DAYS = 7;
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const publicUser = (u) => ({ id: u.id, email: u.email, fullName: u.full_name, role: u.role, createdAt: u.created_at });

async function issueTokens(user) {
  const accessToken = signToken({ sub: user.id, role: user.role, email: user.email, name: user.full_name });
  const refreshToken = randomBytes(48).toString('hex');
  await pool.query(
    `INSERT INTO refresh_tokens (token_hash, user_id, expires_at) VALUES ($1, $2, now() + ($3 || ' days')::interval)`,
    [sha256(refreshToken), user.id, String(REFRESH_TTL_DAYS)],
  );
  return { accessToken, refreshToken, tokenType: 'Bearer', expiresIn: 3600, user: publicUser(user) };
}

const registerSchema = z.object({
  email: z.string().email().toLowerCase(),
  password: z.string().min(8).max(128).regex(/[A-Z]/, 'needs an uppercase letter').regex(/[0-9]/, 'needs a digit'),
  fullName: z.string().trim().min(2).max(120),
});
const loginSchema = z.object({ email: z.string().email().toLowerCase(), password: z.string().min(1) });
const refreshSchema = z.object({ refreshToken: z.string().length(96) });

app.post('/auth/register', validate(registerSchema), asyncHandler(async (req, res) => {
  const { email, password, fullName } = req.body;
  const exists = await pool.query('SELECT 1 FROM users WHERE email = $1', [email]);
  if (exists.rowCount) throw new AppError(409, 'Email already registered', 'EMAIL_TAKEN');

  const { rows } = await pool.query(
    `INSERT INTO users (id, email, password_hash, full_name, role) VALUES ($1,$2,$3,$4,'CLIENT') RETURNING *`,
    [randomUUID(), email, await bcrypt.hash(password, 12), fullName],
  );
  const user = rows[0];
  bus.publish('user.registered', { userId: user.id, email, fullName }, { correlationId: req.id });
  res.status(201).json(await issueTokens(user));
}));

app.post('/auth/login', validate(loginSchema), asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM users WHERE email = $1 AND is_active', [req.body.email]);
  const user = rows[0];
  // Same error for unknown email and wrong password → no user enumeration
  if (!user || !(await bcrypt.compare(req.body.password, user.password_hash))) {
    throw new AppError(401, 'Invalid email or password', 'INVALID_CREDENTIALS');
  }
  await pool.query('UPDATE users SET last_login_at = now() WHERE id = $1', [user.id]);
  res.json(await issueTokens(user));
}));

app.post('/auth/refresh', validate(refreshSchema), asyncHandler(async (req, res) => {
  const hash = sha256(req.body.refreshToken);
  const { rows } = await pool.query(
    `DELETE FROM refresh_tokens rt USING users u
      WHERE rt.token_hash = $1 AND rt.user_id = u.id AND rt.expires_at > now() AND u.is_active
      RETURNING u.*`,
    [hash],
  ); // rotation: the old refresh token is consumed
  if (!rows[0]) throw new AppError(401, 'Invalid refresh token', 'INVALID_REFRESH');
  res.json(await issueTokens(rows[0]));
}));

app.post('/auth/logout', validate(refreshSchema), asyncHandler(async (req, res) => {
  await pool.query('DELETE FROM refresh_tokens WHERE token_hash = $1', [sha256(req.body.refreshToken)]);
  res.status(204).end();
}));

app.get('/auth/me', authenticate, asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM users WHERE id = $1', [req.user.id]);
  if (!rows[0]) throw new AppError(404, 'User not found', 'NOT_FOUND');
  res.json(publicUser(rows[0]));
}));

app.get('/auth/users', authenticate, authorize(ROLES.ADMIN), asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM users ORDER BY created_at DESC LIMIT 200');
  res.json(rows.map(publicUser));
}));

async function seedAdmin() {
  // Second admin = the "checker" for claims above ₹5 lakh (two different approvers are required).
  const admins = [
    [process.env.ADMIN_EMAIL, process.env.ADMIN_PASSWORD, 'Platform Admin'],
    [process.env.SENIOR_ADMIN_EMAIL, process.env.SENIOR_ADMIN_PASSWORD, 'Senior Claims Manager'],
  ];
  for (const [email, password, name] of admins) {
    if (!email || !password) continue;
    await pool.query(
      `INSERT INTO users (id, email, password_hash, full_name, role) VALUES ($1,$2,$3,$4,'ADMIN')
       ON CONFLICT (email) DO NOTHING`,
      [randomUUID(), email.toLowerCase(), await bcrypt.hash(password, 12), name],
    );
    logger.info('admin account ensured', { email });
  }
}

(async () => {
  await retry(() => pool.query('SELECT 1'), { logger, label: 'postgres' });
  await migrate();
  await seedAdmin();
  await bus.connect();
  start(Number(process.env.PORT) || 4001);
})().catch((err) => {
  logger.error('fatal startup error', { error: err.message });
  process.exit(1);
});
