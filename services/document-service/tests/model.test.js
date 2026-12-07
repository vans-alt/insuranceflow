'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  sniffContentType, evidenceBlobName, EVIDENCE_CATEGORIES,
  isImportCandidate, titleFromBlobName,
  DOC_TYPES, blobName, sourceHash, parseWording, scheduleModel, claimLetterModel, wordingModel,
} = require('../src/model');
const { renderPdf, sanitize } = require('../src/render');

const WORDINGS = path.join(__dirname, '..', 'content', 'wordings');
const policy = {
  id: 'p1', policyNumber: 'POL-HEALTH-2026-123456', customerId: 'u1', productCode: 'HEALTH', sumInsured: 500000,
  premium: 7080, termMonths: 12, status: 'ACTIVE', coverage: ['In-patient hospitalisation up to sum insured'],
  insuredDetails: { age: 30, smoker: false, preExistingConditions: [] }, startDate: '2026-12-02', endDate: '2027-12-01',
};

test('every wording parses into titled sections with content', () => {
  for (const f of fs.readdirSync(WORDINGS)) {
    const { title, sections } = parseWording(fs.readFileSync(path.join(WORDINGS, f), 'utf8'));
    assert.ok(title, `${f} has a title`);
    assert.ok(sections.length >= 4, `${f} has sections`);
    for (const s of sections) assert.ok(s.blocks.length, `${f} › ${s.heading} has text`);
  }
});

test('bullets and paragraphs keep their order', () => {
  const { sections } = parseWording('# T\n\n## Waiting periods\n- 30 days\n- 24 months\nReduced when ported.\n');
  assert.deepEqual(sections[0].blocks.map((b) => b.type), ['li', 'li', 'p']);
});

test('private blobs are namespaced by customer, public by product', () => {
  assert.equal(blobName({ docType: DOC_TYPES.POLICY_WORDING, version: 2, productCode: 'MOTOR' }), 'wordings/MOTOR/v2.pdf');
  assert.equal(
    blobName({ docType: DOC_TYPES.POLICY_SCHEDULE, version: 1, ownerId: 'u1', policyNumber: 'POL-1' }),
    'customers/u1/policies/POL-1/schedule-v1.pdf',
  );
});

test('source hash is stable regardless of key order and changes with content', () => {
  assert.equal(sourceHash({ a: 1, b: { c: 2, d: 3 } }), sourceHash({ b: { d: 3, c: 2 }, a: 1 }));
  const active = scheduleModel({ policy, customer: { fullName: 'Asha' }, productName: 'Health Shield' });
  const cancelled = scheduleModel({ policy: { ...policy, status: 'CANCELLED' }, customer: { fullName: 'Asha' }, productName: 'Health Shield' });
  assert.notEqual(sourceHash(active), sourceHash(cancelled));
  assert.equal(cancelled.watermark, 'CANCELLED');
});

test('claim letter shows the approved amount only when approved', () => {
  const claim = { claimNumber: 'CLM-1', policyNumber: 'POL-1', claimType: 'HOSPITALISATION', amount: 45000, incidentDate: '2026-11-20' };
  const ok = claimLetterModel({ claim, decision: 'APPROVED', approvedAmount: 40000, note: 'Bills verified' });
  const no = claimLetterModel({ claim, decision: 'REJECTED', note: 'Waiting period' });
  assert.ok(JSON.stringify(ok).includes('Approved amount'));
  assert.ok(!JSON.stringify(no).includes('Approved amount'));
});

test('renders real PDFs with numbered section headings', async () => {
  const md = fs.readFileSync(path.join(WORDINGS, 'HEALTH.md'), 'utf8');
  for (const model of [wordingModel({ productCode: 'HEALTH', markdown: md }), scheduleModel({ policy, customer: null, productName: 'Health Shield' })]) {
    const pdf = await renderPdf(model);
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    assert.ok(pdf.length > 1500);
  }
});

test('sanitize maps characters the built-in fonts cannot draw', () => {
  assert.equal(sanitize('₹2,000 ≥ limit'), 'Rs. 2,000 >= limit');
});

test('only your own PDFs are imported — never the generated folders', () => {
  assert.equal(isImportCandidate('Motor-Policy-2026.pdf'), true);
  assert.equal(isImportCandidate('uploads/health/Health Shield.PDF'), true);
  assert.equal(isImportCandidate('wordings/HEALTH/v1.pdf'), false);
  assert.equal(isImportCandidate('customers/u1/policies/P/schedule-v1.pdf'), false);
  assert.equal(isImportCandidate('uploads/readme.txt'), false);
  assert.equal(isImportCandidate('other/x.pdf', 'uploads/'), false);
  assert.equal(titleFromBlobName('uploads/motor/Motor_Policy-Wording  2026.pdf'), 'Motor Policy Wording 2026');
});

test('evidence uploads: file type comes from the bytes, not the name', () => {
  assert.equal(sniffContentType(Buffer.from('%PDF-1.7 rest')), 'application/pdf');
  assert.equal(sniffContentType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0])), 'image/jpeg');
  assert.equal(sniffContentType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), 'image/png');
  assert.equal(sniffContentType(Buffer.from('MZ\x90 not a document')), null); // e.g. an .exe renamed to .pdf
  assert.equal(sniffContentType(Buffer.from('<html>')), null);
});

test('evidence blob names are safe and live under the customer folder (never re-imported)', () => {
  const n = evidenceBlobName({ ownerId: 'u1', claimNumber: 'CLM-1', evidenceId: 'e1', filename: '../../etc/passwd Discharge Summary.PDF', contentType: 'application/pdf' });
  assert.equal(n, 'customers/u1/claims/CLM-1/evidence/e1-etc-passwd-Discharge-Summary.pdf');
  assert.ok(!isImportCandidate(n));
  assert.ok(EVIDENCE_CATEGORIES.MEDICAL_REPORT && EVIDENCE_CATEGORIES.ACCIDENT_REPORT && EVIDENCE_CATEGORIES.FIR);
});

const { verificationCode, verifyCode, maskName } = require('../src/model');
test('policy verification codes are deterministic, secret-bound and typo-tolerant on format', () => {
  const c = verificationCode('POL-HEALTH-2026-123456', 's3cret');
  assert.match(c, /^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
  assert.equal(verificationCode('pol-health-2026-123456', 's3cret'), c);
  assert.notEqual(verificationCode('POL-HEALTH-2026-123456', 'other'), c);
  assert.notEqual(verificationCode('POL-HEALTH-2026-123457', 's3cret'), c);
  assert.ok(verifyCode('POL-HEALTH-2026-123456', c.toLowerCase().replace('-', ' '), 's3cret'));
  assert.ok(!verifyCode('POL-HEALTH-2026-123456', 'AAAAA-AAAAA', 's3cret'));
  assert.ok(!verifyCode('POL-HEALTH-2026-123456', '', 's3cret'));
  assert.equal(maskName('Ananya Sharma'), 'A***** S*****');
});

test('schedule model prints the verification block', () => {
  const m = scheduleModel({ policy: { policyNumber: 'POL-HEALTH-2026-1', status: 'ACTIVE', productCode: 'HEALTH', sumInsured: 1, premium: 1, termMonths: 12, coverage: [] },
    customer: { fullName: 'A B' }, verification: { code: 'ABCDE-FGHJK', url: 'https://x/verify' } });
  const v = m.sections.find((s) => s.heading === 'Verify this policy');
  assert.deepEqual(v.rows[0], ['Verification code', 'ABCDE-FGHJK']);
});

const { validationStatus, mergeChecks, uploadChecks } = require('../src/model');
test('document validation status and upload checks', () => {
  const pass = { code: 'X', status: 'PASS' };
  assert.equal(validationStatus([pass]), 'PENDING');
  assert.equal(validationStatus([pass], { aiChecked: true }), 'VALID');
  assert.equal(validationStatus([pass], { aiChecked: true, contentType: 'image/jpeg' }), 'NEEDS_REVIEW');
  assert.equal(validationStatus([pass, { code: 'T', status: 'WARN' }], { aiChecked: true }), 'SUSPICIOUS');
  assert.equal(validationStatus([pass, { code: 'E', status: 'FAIL' }]), 'INVALID');
  assert.deepEqual(mergeChecks([{ code: 'A', status: 'PASS' }], [{ code: 'A', status: 'FAIL' }, { code: 'B', status: 'PASS' }]).map((c) => c.status), ['FAIL', 'PASS']);
  const buf = Buffer.from('%PDF-1.4 hello');
  assert.equal(uploadChecks({ contentType: 'application/pdf', buf, duplicates: [], ownerId: 'u1' }).find((c) => c.code === 'DUPLICATE').status, 'PASS');
  assert.equal(uploadChecks({ contentType: 'application/pdf', buf, duplicates: [{ owner_id: 'u2', claim_number: 'CLM-9' }], ownerId: 'u1' }).find((c) => c.code === 'DUPLICATE').status, 'FAIL');
  assert.equal(uploadChecks({ contentType: 'application/pdf', buf, duplicates: [{ owner_id: 'u1', claim_id: 'c9', claim_number: 'CLM-9' }], ownerId: 'u1', claimId: 'c1' }).find((c) => c.code === 'DUPLICATE').status, 'WARN');
  assert.equal(uploadChecks({ contentType: 'application/pdf', buf: Buffer.from('%PDF /Encrypt'), ownerId: 'u1' }).find((c) => c.code === 'ENCRYPTED').status, 'WARN');
});
