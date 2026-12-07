'use strict';
/**
 * document-service — generates insurance PDFs and keeps them in Azure Blob Storage.
 * DB: PostgreSQL (document_db) — document registry (ids, owners, versions, blob paths).
 * Files: Azure Blob Storage container (Azurite locally) — owned by this service only.
 *
 * Consumes: policy.activated, policy.cancelled  → policy schedule PDF (PRIVATE, owner = customer)
 *           claim.approved, claim.rejected      → claim decision letter PDF (PRIVATE)
 * On boot:  content/wordings/*.md               → product policy wording PDFs (PUBLIC)
 * Import:    PDFs YOU put in the container       → registered as UPLOADED_DOCUMENT (on boot, every IMPORT_INTERVAL_MIN,
 *            (any folder except wordings/, customers/)   and via POST /documents/import). PUBLIC unless the blob has
 *                                                 metadata `ownerid=<customer user id>` → PRIVATE to that customer.
 * Upload:   POST /documents/claims/:claimId/evidence   → claim evidence (medical records, accident reports, FIR,
 *           photos) from the claimant, PRIVATE; the AI claim assessor reads it.
 * Publishes: document.published  (the agent-service indexes it for RAG / claim assessment; notification-service tells the customer)
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const {
  express, createService, EventBus, authenticate, authorize, validate, asyncHandler, AppError,
  assertOwnerOrAdmin, serviceClient, systemToken, retry, ROLES, pagination, z,
} = require('@insure/common');
const { pool, migrate } = require('./db');
const { BlobStore } = require('./blob');
const { renderPdf } = require('./render');
const {
  DOC_TYPES, VISIBILITY, docKeys, blobName, sourceHash, scheduleModel, claimLetterModel, wordingModel,
  isImportCandidate, titleFromBlobName,
  EVIDENCE_CATEGORIES, MAX_EVIDENCE_BYTES, MAX_EVIDENCE_FILES, sniffContentType, evidenceBlobName,
  KYC_DOCUMENT_TYPES, MAX_KYC_FILES, kycBlobName, verificationCode, verifyCode, maskName,
  validationStatus, mergeChecks, uploadChecks, CLIENT_VALIDATION_TEXT,
} = require('./model');

const SERVICE = 'document-service';
const { app, logger, start } = createService(SERVICE);
const bus = new EventBus(SERVICE, logger);
const policyApi = serviceClient(process.env.POLICY_URL);
const customerApi = serviceClient(process.env.CUSTOMER_URL);
const claimsApi = serviceClient(process.env.CLAIMS_URL);
const VERIFY_SECRET = process.env.DOC_VERIFY_SECRET || process.env.JWT_SECRET;
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const quoteApi = serviceClient(process.env.QUOTE_URL);
const WORDINGS_DIR = process.env.WORDINGS_DIR || path.join(__dirname, '..', 'content', 'wordings');
const IMPORT_PREFIX = process.env.IMPORT_PREFIX || '';              // e.g. "uploads/" to import only that folder
const IMPORT_INTERVAL_MIN = Number(process.env.IMPORT_INTERVAL_MIN ?? 10); // 0 = only on boot / on demand

const blobs = new BlobStore({
  connectionString: process.env.AZURE_STORAGE_CONNECTION_STRING,
  accountUrl: process.env.AZURE_STORAGE_ACCOUNT_URL,
  container: process.env.AZURE_STORAGE_CONTAINER || 'insureflow-documents',
});

const toDto = (r) => r && ({
  id: r.id, docKey: r.doc_key, docType: r.doc_type, title: r.title, visibility: r.visibility, ownerId: r.owner_id,
  productCode: r.product_code, policyId: r.policy_id, policyNumber: r.policy_number, claimId: r.claim_id,
  claimNumber: r.claim_number, version: r.version, sizeBytes: r.size_bytes, createdAt: r.created_at, updatedAt: r.updated_at,
  category: r.category || null, contentType: r.content_type || 'application/pdf', originalName: r.original_name || null,
  downloadPath: `/api/documents/${r.id}/download`,
  ...(r.doc_type === DOC_TYPES.POLICY_SCHEDULE && r.policy_number ? { verificationCode: verificationCode(r.policy_number, VERIFY_SECRET) } : {}),
});

// ───────────────────────────── validation reports ─────────────────────────────
async function saveValidation(documentId, incoming, { aiChecked = false, contentType } = {}) {
  const { rows: [cur] } = await pool.query('SELECT checks, ai_checked FROM document_validations WHERE document_id = $1', [documentId]);
  const checks = mergeChecks(cur?.checks || [], incoming);
  const ai = aiChecked || Boolean(cur?.ai_checked);
  const status = validationStatus(checks, { aiChecked: ai, contentType });
  await pool.query(
    `INSERT INTO document_validations (document_id, status, checks, ai_checked, updated_at) VALUES ($1,$2,$3,$4,now())
     ON CONFLICT (document_id) DO UPDATE SET status = EXCLUDED.status, checks = EXCLUDED.checks, ai_checked = EXCLUDED.ai_checked, updated_at = now()`,
    [documentId, status, JSON.stringify(checks), ai],
  );
  return status;
}

/** Attach the validation report: admins see every check, customers a plain status (never the fraud signals). */
async function withValidation(docs, user) {
  const ids = docs.filter((d) => d && ['CLAIM_EVIDENCE', 'KYC_DOCUMENT'].includes(d.docType)).map((d) => d.id);
  if (!ids.length) return docs;
  const { rows } = await pool.query('SELECT * FROM document_validations WHERE document_id = ANY($1::uuid[])', [ids]);
  const byId = new Map(rows.map((r) => [r.document_id, r]));
  return docs.map((d) => {
    const v = byId.get(d.id);
    if (!v) return d;
    return { ...d, validation: user.role === ROLES.ADMIN
      ? { status: v.status, checks: v.checks, aiChecked: v.ai_checked, updatedAt: v.updated_at }
      : { status: v.status, message: CLIENT_VALIDATION_TEXT[v.status] } };
  });
}

async function duplicatesOf(hash, excludeId) {
  const { rows } = await pool.query(
    `SELECT id, owner_id, claim_id, claim_number FROM documents WHERE source_hash = $1 AND id <> $2 AND doc_type IN ('CLAIM_EVIDENCE','KYC_DOCUMENT') LIMIT 5`,
    [hash, excludeId],
  );
  return rows;
}

// ───────────────────────────── core: render → blob → registry → event ─────────────────────────────
/**
 * Idempotent: the same render input (sourceHash) never creates a new version or event,
 * so duplicate deliveries and re-runs are harmless. A per-docKey advisory lock serialises
 * concurrent renders of the same document.
 */
async function publishDocument(spec, model, { correlationId } = {}) {
  const hash = sourceHash(model);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [spec.docKey]);
    const { rows: [existing] } = await client.query('SELECT * FROM documents WHERE doc_key = $1', [spec.docKey]);
    if (existing && existing.source_hash === hash) {
      await client.query('ROLLBACK');
      return { document: existing, changed: false };
    }
    const id = existing?.id || randomUUID();
    const version = existing ? existing.version + 1 : 1;
    const pdf = await renderPdf(model);
    const name = blobName({ ...spec, version });
    await blobs.upload(name, pdf, {
      documentId: id, docType: spec.docType, version, visibility: spec.visibility, ownerId: spec.ownerId,
      productCode: spec.productCode, sourceHash: hash,
    });
    const { rows: [doc] } = await client.query(
      `INSERT INTO documents (id, doc_key, doc_type, title, visibility, owner_id, product_code, policy_id, policy_number,
                              claim_id, claim_number, version, blob_name, size_bytes, source_hash)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       ON CONFLICT (doc_key) DO UPDATE SET title = EXCLUDED.title, version = EXCLUDED.version, blob_name = EXCLUDED.blob_name,
         size_bytes = EXCLUDED.size_bytes, source_hash = EXCLUDED.source_hash, policy_number = EXCLUDED.policy_number,
         claim_number = EXCLUDED.claim_number, updated_at = now()
       RETURNING *`,
      [id, spec.docKey, spec.docType, model.title, spec.visibility, spec.ownerId || null, spec.productCode || null,
        spec.policyId || null, spec.policyNumber || null, spec.claimId || null, spec.claimNumber || null,
        version, name, pdf.length, hash],
    );
    await client.query('INSERT INTO document_versions (document_id, version, blob_name, source_hash) VALUES ($1,$2,$3,$4)', [id, version, name, hash]);
    await client.query('COMMIT');
    bus.publish('document.published', {
      documentId: doc.id, docKey: doc.doc_key, version: doc.version, docType: doc.doc_type, title: doc.title,
      visibility: doc.visibility, ownerId: doc.owner_id, productCode: doc.product_code, policyId: doc.policy_id,
      policyNumber: doc.policy_number, claimId: doc.claim_id, claimNumber: doc.claim_number, sizeBytes: doc.size_bytes,
      contentType: 'application/pdf', category: null,
    }, { correlationId });
    logger.info('document.generated', { docKey: doc.doc_key, version, bytes: pdf.length });
    return { document: doc, changed: true };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

let productNames = null;
async function productName(code) {
  if (!productNames) {
    try {
      const list = await quoteApi('/products');
      productNames = Object.fromEntries(list.map((p) => [p.code, p.name]));
    } catch {
      return code;
    }
  }
  return productNames[code] || code;
}

async function generateSchedule(policyId, { token = systemToken(SERVICE), correlationId } = {}) {
  const policy = await policyApi(`/policies/${policyId}`, { token });
  const customer = await customerApi(`/customers/${policy.customerId}`, { token: systemToken(SERVICE) }).catch(() => null);
  if (!['ACTIVE', 'CANCELLED', 'EXPIRED'].includes(policy.status)) {
    throw new AppError(409, `No schedule for a ${policy.status} policy`, 'NOT_ISSUED');
  }
  const verification = { code: verificationCode(policy.policyNumber, VERIFY_SECRET), url: `${PUBLIC_BASE_URL}/verify` };
  const model = scheduleModel({ policy, customer, productName: await productName(policy.productCode), verification });
  return publishDocument({
    docKey: docKeys.schedule(policy.id), docType: DOC_TYPES.POLICY_SCHEDULE, visibility: VISIBILITY.PRIVATE,
    ownerId: policy.customerId, productCode: policy.productCode, policyId: policy.id, policyNumber: policy.policyNumber,
  }, model, { correlationId });
}

async function publishWordings({ correlationId } = {}) {
  const files = (await fs.readdir(WORDINGS_DIR)).filter((f) => f.endsWith('.md')).sort();
  const results = [];
  for (const file of files) {
    const productCode = path.basename(file, '.md').toUpperCase();
    const markdown = await fs.readFile(path.join(WORDINGS_DIR, file), 'utf8');
    const { document, changed } = await publishDocument({
      docKey: docKeys.wording(productCode), docType: DOC_TYPES.POLICY_WORDING, visibility: VISIBILITY.PUBLIC, productCode,
    }, wordingModel({ productCode, markdown }), { correlationId });
    results.push({ productCode, version: document.version, changed });
  }
  return results;
}

/**
 * Register PDFs that were uploaded straight into the Blob container (portal, az CLI, Storage Explorer).
 * The file is NOT re-rendered: the row points at the existing blob. Idempotent: the blob's etag is the source hash,
 * so an unchanged file is skipped and a re-uploaded file becomes a new version (and is re-indexed by the agent).
 */
async function importBlobs({ prefix = IMPORT_PREFIX, correlationId } = {}) {
  const results = [];
  for (const b of await blobs.list(prefix)) {
    if (!isImportCandidate(b.name, prefix)) continue;
    const meta = Object.fromEntries(Object.entries(b.metadata).map(([k, v]) => [k.toLowerCase(), v]));
    const ownerId = meta.ownerid || null;
    const visibility = ownerId ? VISIBILITY.PRIVATE : VISIBILITY.PUBLIC;
    const docKey = docKeys.upload(b.name);
    const hash = sourceHash({ etag: b.etag, name: b.name, ownerId });
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [docKey]);
      const { rows: [existing] } = await client.query('SELECT * FROM documents WHERE doc_key = $1', [docKey]);
      if (existing && existing.source_hash === hash) {
        await client.query('ROLLBACK');
        continue;
      }
      const id = existing?.id || randomUUID();
      const version = existing ? existing.version + 1 : 1;
      const title = (meta.title || titleFromBlobName(b.name)).slice(0, 200);
      const { rows: [doc] } = await client.query(
        `INSERT INTO documents (id, doc_key, doc_type, title, visibility, owner_id, product_code, version, blob_name, size_bytes, source_hash)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT (doc_key) DO UPDATE SET title = EXCLUDED.title, visibility = EXCLUDED.visibility, owner_id = EXCLUDED.owner_id,
           version = EXCLUDED.version, size_bytes = EXCLUDED.size_bytes, source_hash = EXCLUDED.source_hash, updated_at = now()
         RETURNING *`,
        [id, docKey, DOC_TYPES.UPLOADED_DOCUMENT, title, visibility, ownerId, meta.productcode || null, version, b.name, b.size || 0, hash],
      );
      await client.query('INSERT INTO document_versions (document_id, version, blob_name, source_hash) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [id, version, b.name, hash]);
      await client.query('COMMIT');
      bus.publish('document.published', {
        documentId: doc.id, docKey, version, docType: doc.doc_type, title: doc.title, visibility, ownerId,
        productCode: doc.product_code, policyId: null, policyNumber: null, claimId: null, claimNumber: null, sizeBytes: doc.size_bytes,
        contentType: 'application/pdf', category: null,
      }, { correlationId });
      logger.info('document.imported', { blob: b.name, version, visibility });
      results.push({ blob: b.name, title, version, visibility });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      logger.error('document.import_failed', { blob: b.name, error: err.message });
    } finally {
      client.release();
    }
  }
  return results;
}

// ───────────────────────────── event consumers (idempotent) ─────────────────────────────
async function onEvent(evt) {
  const d = evt.data;
  switch (evt.type) {
    case 'policy.activated':
    case 'policy.cancelled':
      await generateSchedule(d.policyId, { correlationId: evt.correlationId });
      break;
    case 'claim.approved':
    case 'claim.rejected': {
      const token = systemToken(SERVICE);
      const claim = await claimsApi(`/claims/${d.claimId}`, { token });
      const customer = await customerApi(`/customers/${d.customerId}`, { token }).catch(() => null);
      const model = claimLetterModel({
        claim, decision: evt.type === 'claim.approved' ? 'APPROVED' : 'REJECTED',
        approvedAmount: d.approvedAmount, note: d.note, customer,
      });
      await publishDocument({
        docKey: docKeys.claimLetter(d.claimId), docType: DOC_TYPES.CLAIM_DECISION_LETTER, visibility: VISIBILITY.PRIVATE,
        ownerId: d.customerId, productCode: claim.productCode, policyId: d.policyId, policyNumber: claim.policyNumber,
        claimId: d.claimId, claimNumber: d.claimNumber,
      }, model, { correlationId: evt.correlationId });
      break;
    }
    case 'document.validated': {
      if (!/^[0-9a-f-]{36}$/i.test(String(d.documentId || ''))) break;
      const { rows: [doc] } = await pool.query('SELECT id, content_type, doc_type FROM documents WHERE id = $1', [d.documentId]);
      if (!doc || !['CLAIM_EVIDENCE', 'KYC_DOCUMENT'].includes(doc.doc_type)) break;
      const checks = (d.checks || []).filter((c) => c && c.code && ['PASS', 'WARN', 'FAIL', 'SKIP'].includes(c.status)).slice(0, 30)
        .map((c) => ({ code: String(c.code).slice(0, 40), label: String(c.label || c.code).slice(0, 120), status: c.status,
          detail: c.detail ? String(c.detail).slice(0, 300) : '', source: d.source || 'ai' }));
      const status = await saveValidation(doc.id, checks, { aiChecked: true, contentType: doc.content_type });
      logger.info('document.validation', { documentId: doc.id, status, source: d.source });
      break;
    }
    default:
  }
}

// ───────────────────────────── HTTP API ─────────────────────────────
const listQuery = pagination.extend({
  docType: z.enum(Object.values(DOC_TYPES)).optional(),
  policyId: z.string().max(64).optional(),
  claimId: z.string().max(64).optional(),
  customerId: z.string().max(64).optional(), // ADMIN only
});

// ───────────── PUBLIC: verify a policy document (no login) ─────────────
// Same answer for "unknown policy" and "wrong code" so the endpoint can't be used to discover policy numbers.
// Returns LIVE status from policy-service, so an old PDF of a cancelled policy shows CANCELLED.
const verifyQuery = z.object({
  policyNumber: z.string().trim().toUpperCase().regex(/^POL-[A-Z]{2,10}-\d{4}-\d{6}$/, 'Policy numbers look like POL-HEALTH-2026-123456'),
  code: z.string().trim().min(10).max(12),
});
const verifyHits = new Map();
function verifyRateLimit(req, _res, next) {
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const now = Date.now();
  const e = verifyHits.get(ip) || { n: 0, reset: now + 60_000 };
  if (now > e.reset) { e.n = 0; e.reset = now + 60_000; }
  e.n += 1;
  verifyHits.set(ip, e);
  if (verifyHits.size > 10_000) verifyHits.clear();
  if (e.n > 20) return next(new AppError(429, 'Too many checks — please wait a minute', 'RATE_LIMITED'));
  return next();
}
app.get('/documents/verify', verifyRateLimit, validate(verifyQuery, 'query'), asyncHandler(async (req, res) => {
  const { policyNumber, code } = req.query;
  const checkedAt = new Date().toISOString();
  if (!verifyCode(policyNumber, code, VERIFY_SECRET)) {
    logger.info('policy.verify', { result: 'invalid' });
    return res.json({ valid: false, checkedAt, message: 'We could not verify this policy. Check the policy number and code, or contact InsureFlow.' });
  }
  const token = systemToken(SERVICE);
  const policy = await policyApi(`/policies/${encodeURIComponent(policyNumber)}`, { token }).catch(() => null);
  if (!policy) return res.json({ valid: false, checkedAt, message: 'We could not verify this policy. Check the policy number and code, or contact InsureFlow.' });
  const customer = await customerApi(`/customers/${encodeURIComponent(policy.customerId)}`, { token }).catch(() => null);
  const { rows: [schedule] } = await pool.query("SELECT version, updated_at FROM documents WHERE policy_id = $1 AND doc_type = 'POLICY_SCHEDULE'", [policy.id]);
  logger.info('policy.verify', { result: 'valid', policyNumber, status: policy.status });
  res.json({
    valid: true, checkedAt, policyNumber: policy.policyNumber, productCode: policy.productCode, status: policy.status,
    inForce: policy.status === 'ACTIVE', startDate: policy.startDate, endDate: policy.endDate,
    policyholder: maskName(customer?.fullName),
    schedule: schedule ? { version: schedule.version, issuedAt: schedule.updated_at } : null,
    message: policy.status === 'ACTIVE' ? 'This is a genuine InsureFlow policy and it is in force.' : `This is a genuine InsureFlow policy, but it is ${policy.status.replace(/_/g, ' ').toLowerCase()}.`,
  });
}));

app.use('/documents', authenticate);

// before /documents/:id so the literal path isn't read as an id
app.get('/documents/evidence-categories', (_req, res) => res.json(EVIDENCE_CATEGORIES));

app.get('/documents', validate(listQuery, 'query'), asyncHandler(async (req, res) => {
  const { docType, policyId, claimId, customerId, limit, offset } = req.query;
  const where = [];
  const params = [];
  const add = (sql, v) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)); };
  if (req.user.role !== ROLES.ADMIN) {
    params.push(req.user.id);
    where.push(`(owner_id = $${params.length} OR visibility = 'PUBLIC')`); // clients: own docs + public wordings
  } else if (customerId) add('owner_id = ?', customerId);
  if (docType) add('doc_type = ?', docType);
  if (policyId) add('policy_id = ?', policyId);
  if (claimId) add('claim_id = ?', claimId);
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const { rows } = await pool.query(
    `SELECT * FROM documents ${clause} ORDER BY updated_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset],
  );
  const { rows: [{ total }] } = await pool.query(`SELECT COUNT(*)::int AS total FROM documents ${clause}`, params);
  res.json({ items: await withValidation(rows.map(toDto), req.user), total, limit, offset });
}));

async function loadAuthorized(req) {
  const id = req.params.id;
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new AppError(404, 'Document not found', 'NOT_FOUND');
  const { rows: [doc] } = await pool.query('SELECT * FROM documents WHERE id = $1', [id]);
  if (!doc) throw new AppError(404, 'Document not found', 'NOT_FOUND');
  if (doc.visibility === VISIBILITY.PRIVATE) assertOwnerOrAdmin(req.user, doc.owner_id);
  return doc;
}

app.get('/documents/:id', asyncHandler(async (req, res) => res.json((await withValidation([toDto(await loadAuthorized(req))], req.user))[0])));

// Validation report of one document (admin: all checks; owner: plain status).
app.get('/documents/:id/validation', asyncHandler(async (req, res) => {
  const doc = await loadAuthorized(req);
  const [withV] = await withValidation([toDto(doc)], req.user);
  res.json(withV.validation || { status: 'NOT_APPLICABLE' });
}));

app.get('/documents/:id/download', asyncHandler(async (req, res) => {
  const doc = await loadAuthorized(req);
  const { stream, contentLength } = await blobs.download(doc.blob_name);
  const ext = { 'image/jpeg': 'jpg', 'image/png': 'png' }[doc.content_type] || 'pdf';
  const filename = doc.original_name
    ? doc.original_name
    : `${(doc.policy_number || doc.claim_number || doc.product_code || 'document')}-${doc.doc_type.toLowerCase()}-v${doc.version}.${ext}`;
  res.setHeader('content-type', doc.content_type || 'application/pdf');
  res.setHeader('content-disposition', `attachment; filename="${filename.replace(/[^\w.-]/g, '_')}"`);
  res.setHeader('cache-control', 'private, no-store');
  if (contentLength) res.setHeader('content-length', contentLength);
  logger.info('document.downloaded', { documentId: doc.id, by: req.user.id, actor: req.actor });
  stream.on('error', (err) => res.destroy(err));
  stream.pipe(res);
}));

// ───────────── claim evidence upload (raw body: the file itself; metadata in the query string) ─────────────
const evidenceQuery = z.object({
  category: z.enum(Object.keys(EVIDENCE_CATEGORIES)),
  filename: z.string().trim().min(1).max(200).default('document'),
});

app.post('/documents/claims/:claimId/evidence',
  express.raw({ type: () => true, limit: MAX_EVIDENCE_BYTES }),
  validate(evidenceQuery, 'query'),
  asyncHandler(async (req, res) => {
    // claims-service enforces ownership (owner or admin) with the caller's own token
    const claim = await claimsApi(`/claims/${encodeURIComponent(req.params.claimId)}`, { req });
    if (!['SUBMITTED', 'UNDER_REVIEW'].includes(claim.status)) {
      throw new AppError(409, `Documents can't be added to a ${claim.status} claim`, 'CLAIM_CLOSED');
    }
    const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!buf.length) throw new AppError(400, 'Empty file', 'EMPTY_FILE');
    const contentType = sniffContentType(buf);
    if (!contentType) throw new AppError(415, 'Only PDF, JPEG or PNG files are accepted', 'UNSUPPORTED_FILE');
    const { rows: [{ n }] } = await pool.query('SELECT COUNT(*)::int AS n FROM documents WHERE claim_id = $1 AND doc_type = $2', [claim.id, DOC_TYPES.CLAIM_EVIDENCE]);
    if (n >= MAX_EVIDENCE_FILES) throw new AppError(422, `At most ${MAX_EVIDENCE_FILES} files per claim`, 'TOO_MANY_FILES');

    const id = randomUUID();
    const { category, filename } = req.query;
    const name = evidenceBlobName({ ownerId: claim.customerId, claimNumber: claim.claimNumber, evidenceId: id, filename, contentType });
    const hash = createHash('sha256').update(buf).digest('hex');
    await blobs.upload(name, buf, { documentId: id, docType: DOC_TYPES.CLAIM_EVIDENCE, category, ownerId: claim.customerId, claimId: claim.id }, contentType);
    const title = `${EVIDENCE_CATEGORIES[category]} — ${claim.claimNumber}`;
    const { rows: [doc] } = await pool.query(
      `INSERT INTO documents (id, doc_key, doc_type, title, visibility, owner_id, policy_id, policy_number, claim_id, claim_number,
                              version, blob_name, size_bytes, source_hash, category, content_type, original_name)
       VALUES ($1,$2,$3,$4,'PRIVATE',$5,$6,$7,$8,$9,1,$10,$11,$12,$13,$14,$15) RETURNING *`,
      [id, `evidence:${id}`, DOC_TYPES.CLAIM_EVIDENCE, title.slice(0, 200), claim.customerId, claim.policyId, claim.policyNumber,
        claim.id, claim.claimNumber, name, buf.length, hash, category, contentType, String(filename).slice(0, 200)],
    );
    await pool.query('INSERT INTO document_versions (document_id, version, blob_name, source_hash) VALUES ($1,1,$2,$3)', [id, name, hash]);
    await saveValidation(id, uploadChecks({ contentType, buf, duplicates: await duplicatesOf(hash, id), ownerId: claim.customerId, claimId: claim.id }), { contentType });
    bus.publish('document.published', {
      documentId: id, docKey: doc.doc_key, version: 1, docType: DOC_TYPES.CLAIM_EVIDENCE, title: doc.title, visibility: 'PRIVATE',
      ownerId: claim.customerId, productCode: null, policyId: claim.policyId, policyNumber: claim.policyNumber, claimId: claim.id,
      claimNumber: claim.claimNumber, sizeBytes: buf.length, contentType, category,
    }, { correlationId: req.id });
    logger.info('claim.evidence_uploaded', { claimId: claim.id, category, contentType, bytes: buf.length, by: req.user.id, actor: req.actor });
    res.status(201).json((await withValidation([toDto(doc)], req.user))[0]);
  }));

// ───────────── KYC identity document upload (the customer's own; PRIVATE; not indexed, no event) ─────────────
// customer-service references the returned id in POST /customers/me/kyc; the agent's KYC verifier reads it.
const kycQuery = z.object({
  documentType: z.enum(Object.keys(KYC_DOCUMENT_TYPES)),
  filename: z.string().trim().min(1).max(200).default('id-document'),
});

app.post('/documents/kyc',
  authorize(ROLES.CLIENT),
  express.raw({ type: () => true, limit: MAX_EVIDENCE_BYTES }),
  validate(kycQuery, 'query'),
  asyncHandler(async (req, res) => {
    const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!buf.length) throw new AppError(400, 'Empty file', 'EMPTY_FILE');
    const contentType = sniffContentType(buf);
    if (!contentType) throw new AppError(415, 'Only PDF, JPEG or PNG files are accepted', 'UNSUPPORTED_FILE');
    const ownerId = req.user.id;
    const { rows: [{ n }] } = await pool.query('SELECT COUNT(*)::int AS n FROM documents WHERE owner_id = $1 AND doc_type = $2', [ownerId, DOC_TYPES.KYC_DOCUMENT]);
    if (n >= MAX_KYC_FILES) throw new AppError(422, 'Too many KYC uploads — contact support', 'TOO_MANY_FILES');

    const id = randomUUID();
    const { documentType, filename } = req.query;
    const name = kycBlobName({ ownerId, documentId: id, documentType, contentType });
    const hash = createHash('sha256').update(buf).digest('hex');
    await blobs.upload(name, buf, { documentId: id, docType: DOC_TYPES.KYC_DOCUMENT, category: documentType, ownerId }, contentType);
    const { rows: [doc] } = await pool.query(
      `INSERT INTO documents (id, doc_key, doc_type, title, visibility, owner_id, version, blob_name, size_bytes, source_hash,
                              category, content_type, original_name)
       VALUES ($1,$2,$3,$4,'PRIVATE',$5,1,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [id, `kyc:${id}`, DOC_TYPES.KYC_DOCUMENT, `KYC — ${KYC_DOCUMENT_TYPES[documentType]}`, ownerId, name, buf.length, hash,
        documentType, contentType, String(filename).slice(0, 200)],
    );
    await pool.query('INSERT INTO document_versions (document_id, version, blob_name, source_hash) VALUES ($1,1,$2,$3)', [id, name, hash]);
    await saveValidation(id, uploadChecks({ contentType, buf, duplicates: await duplicatesOf(hash, id), ownerId }), { contentType });
    logger.info('kyc.document_uploaded', { documentId: id, documentType, contentType, bytes: buf.length, by: ownerId });
    res.status(201).json((await withValidation([toDto(doc)], req.user))[0]);
  }));

const importBody = z.object({ prefix: z.string().max(500).optional() });
app.post('/documents/import', authorize(ROLES.ADMIN), validate(importBody), asyncHandler(async (req, res) => {
  const imported = await importBlobs({ prefix: req.body.prefix ?? IMPORT_PREFIX, correlationId: req.id });
  res.json({ imported, count: imported.length });
}));

app.post('/documents/wordings/publish', authorize(ROLES.ADMIN), asyncHandler(async (req, res) => {
  res.json({ results: await publishWordings({ correlationId: req.id }) });
}));

// Owner or admin: policy-service checks access with the caller's own token before we render.
app.post('/documents/policies/:policyId/regenerate', asyncHandler(async (req, res) => {
  await policyApi(`/policies/${encodeURIComponent(req.params.policyId)}`, { req });
  const { document, changed } = await generateSchedule(req.params.policyId, { correlationId: req.id });
  res.json({ ...toDto(document), changed });
}));

(async () => {
  await retry(() => pool.query('SELECT 1'), { logger, label: 'postgres' });
  await migrate();
  await retry(() => blobs.ensureContainer(), { logger, label: 'blob storage' });
  await bus.connect();
  await bus.subscribe(['policy.activated', 'policy.cancelled', 'claim.approved', 'claim.rejected', 'document.validated'], onEvent);
  start(Number(process.env.PORT) || 4009);
  const wordings = await publishWordings();
  logger.info('wordings ready', { wordings });
  const imported = await importBlobs();
  logger.info('blob import done', { count: imported.length, prefix: IMPORT_PREFIX || '(whole container)' });
  if (IMPORT_INTERVAL_MIN > 0) {
    setInterval(() => importBlobs().catch((err) => logger.error('blob import failed', { error: err.message })), IMPORT_INTERVAL_MIN * 60_000).unref();
  }
})().catch((err) => {
  logger.error('fatal startup error', { error: err.message });
  process.exit(1);
});
