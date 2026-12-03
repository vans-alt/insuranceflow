'use strict';
/**
 * Pure functions (no I/O) — unit-tested in tests/model.test.js.
 * They decide WHAT a document contains, its identity (docKey), where it lives in Blob Storage,
 * and whether a re-render is a real change (sourceHash).
 */
const { createHash } = require('node:crypto');

const DOC_TYPES = Object.freeze({
  POLICY_WORDING: 'POLICY_WORDING',
  POLICY_SCHEDULE: 'POLICY_SCHEDULE',
  CLAIM_DECISION_LETTER: 'CLAIM_DECISION_LETTER',
  UPLOADED_DOCUMENT: 'UPLOADED_DOCUMENT', // your own PDFs placed in the Blob container (imported, not rendered)
  CLAIM_EVIDENCE: 'CLAIM_EVIDENCE',       // files a customer attaches to a claim (medical records, accident reports…)
});

/** What a claimant can attach. The AI assessor checks these against the claim type's checklist. */
const EVIDENCE_CATEGORIES = Object.freeze({
  MEDICAL_REPORT: 'Medical report / prescription',
  DISCHARGE_SUMMARY: 'Hospital discharge summary',
  HOSPITAL_BILL: 'Hospital bill / pharmacy receipts',
  ACCIDENT_REPORT: 'Accident / surveyor report',
  FIR: 'Police FIR',
  PHOTO: 'Photos of damage or injury',
  DEATH_CERTIFICATE: 'Death certificate',
  TRAVEL_DOCUMENT: 'Travel / airline documents (PIR, delay letter)',
  REPAIR_ESTIMATE: 'Garage repair estimate / invoice',
  OTHER: 'Other supporting document',
});
const MAX_EVIDENCE_BYTES = 10 * 1024 * 1024;
const MAX_EVIDENCE_FILES = 15;

/** Trust the bytes, not the browser's content-type: only real PDFs, JPEGs and PNGs are accepted. */
function sniffContentType(buf) {
  if (!buf || buf.length < 8) return null;
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  return null;
}

const EXT = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png' };
/** Safe, unique blob name under the customer's own folder (never re-imported: customers/ is a generated prefix). */
function evidenceBlobName({ ownerId, claimNumber, evidenceId, filename, contentType }) {
  const base = String(filename || 'document').replace(/\.[a-z0-9]{1,5}$/i, '').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'document';
  return `customers/${ownerId}/claims/${claimNumber}/evidence/${evidenceId}-${base}.${EXT[contentType] || 'bin'}`;
}
const VISIBILITY = Object.freeze({ PUBLIC: 'PUBLIC', PRIVATE: 'PRIVATE' });

const docKeys = {
  wording: (productCode) => `wording:${productCode}`,
  schedule: (policyId) => `policy-schedule:${policyId}`,
  claimLetter: (claimId) => `claim-letter:${claimId}`,
  upload: (blobName) => `upload:${blobName}`.slice(0, 120),
};

// Folders this service generates itself — never re-imported as "uploaded" documents.
const GENERATED_PREFIXES = ['wordings/', 'customers/'];

/** Should a blob found in the container be imported as an UPLOADED_DOCUMENT? */
function isImportCandidate(name, prefix = '') {
  return name.toLowerCase().endsWith('.pdf')
    && name.startsWith(prefix)
    && !GENERATED_PREFIXES.some((p) => name.startsWith(p))
    && name.length <= 1000;
}

/** "uploads/motor/Motor Policy Wording 2026.pdf" → "Motor Policy Wording 2026" */
function titleFromBlobName(name) {
  const base = name.split('/').pop().replace(/\.pdf$/i, '');
  return base.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200) || 'Document';
}

/** Blob paths: public wordings by product; private documents namespaced by customer. */
function blobName({ docType, version, productCode, ownerId, policyNumber, claimNumber }) {
  switch (docType) {
    case DOC_TYPES.POLICY_WORDING:
      return `wordings/${productCode}/v${version}.pdf`;
    case DOC_TYPES.POLICY_SCHEDULE:
      return `customers/${ownerId}/policies/${policyNumber}/schedule-v${version}.pdf`;
    case DOC_TYPES.CLAIM_DECISION_LETTER:
      return `customers/${ownerId}/claims/${claimNumber}/decision-v${version}.pdf`;
    default:
      throw new Error(`unknown docType ${docType}`);
  }
}

/** Stable JSON (sorted keys) so the same input always hashes the same → idempotent re-renders. */
function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}
const sourceHash = (model) => createHash('sha256').update(stableStringify(model)).digest('hex');

/**
 * Wording markdown → sections. Format (same as the agent's knowledge files):
 *   # Title
 *   ## Section heading
 *   paragraph text… / "- bullet"
 */
function parseWording(markdown) {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  let title = '';
  const sections = [];
  let current = null;
  let para = [];
  const flush = () => {
    if (current && para.length) current.blocks.push({ type: 'p', text: para.join(' ').trim() });
    para = [];
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (line.startsWith('# ') && !title) { title = line.slice(2).trim(); continue; }
    if (line.startsWith('## ')) {
      flush();
      current = { heading: line.slice(3).trim(), blocks: [] };
      sections.push(current);
      continue;
    }
    if (!current) continue;
    if (!line) { flush(); continue; }
    if (/^[-*] /.test(line)) { flush(); current.blocks.push({ type: 'li', text: line.slice(2).trim() }); continue; }
    para.push(line);
  }
  flush();
  return { title, sections };
}

const inr = (n) => (n == null ? '-' : `Rs. ${Number(n).toLocaleString('en-IN', {
  minimumFractionDigits: Number.isInteger(Number(n)) ? 0 : 2, maximumFractionDigits: 2,
})}`);
const isoDay = (d) => (d ? String(d instanceof Date ? d.toISOString() : d).slice(0, 10) : '-');

/** Render model for a policy schedule (built from policy-service + customer-service data). */
function scheduleModel({ policy, customer, productName }) {
  const sections = [
    {
      heading: 'Policy details',
      rows: [
        ['Policy number', policy.policyNumber],
        ['Status', policy.status],
        ['Product', `${productName || policy.productCode} (${policy.productCode})`],
        ['Policyholder', customer?.fullName || policy.customerId],
        ['Sum insured', inr(policy.sumInsured)],
        ['Annual premium (incl. GST)', inr(policy.premium)],
        ['Term', `${policy.termMonths} months`],
        ['Period of insurance', `${isoDay(policy.startDate)} to ${isoDay(policy.endDate)}`],
      ],
    },
  ];
  const insured = Object.entries(policy.insuredDetails || {}).filter(([, v]) => v !== null && v !== undefined && v !== '');
  if (insured.length) {
    sections.push({
      heading: 'Insured details',
      rows: insured.map(([k, v]) => [k.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()), Array.isArray(v) ? v.join(', ') || 'None' : typeof v === 'object' ? stableStringify(v) : String(v)]),
    });
  }
  sections.push({ heading: 'Coverage', bullets: policy.coverage?.length ? policy.coverage : ['As per the policy wording'] });
  const nominees = (customer?.nominees || []).map((n) => `${n.name} (${n.relationship || 'nominee'}) - ${n.sharePercent}%`);
  if (nominees.length) sections.push({ heading: 'Nominees', bullets: nominees });
  sections.push({
    heading: 'Important information',
    paragraphs: [
      `Read this schedule together with the ${productName || policy.productCode} policy wording. Where they differ, this schedule applies.`,
      policy.status === 'CANCELLED'
        ? 'This policy has been CANCELLED. No cover is provided after the cancellation date.'
        : 'Keep this schedule safe. Quote the policy number in every claim or query.',
    ],
  });
  return {
    docType: DOC_TYPES.POLICY_SCHEDULE,
    title: `Policy schedule ${policy.policyNumber}`,
    subtitle: `${productName || policy.productCode} | Status: ${policy.status}`,
    watermark: policy.status === 'CANCELLED' ? 'CANCELLED' : null,
    sections,
  };
}

/** Render model for a claim decision letter. */
function claimLetterModel({ claim, decision, approvedAmount, note, customer }) {
  const approved = decision === 'APPROVED';
  return {
    docType: DOC_TYPES.CLAIM_DECISION_LETTER,
    title: `Claim decision ${claim.claimNumber}`,
    subtitle: approved ? 'Decision: APPROVED' : 'Decision: NOT APPROVED',
    watermark: null,
    sections: [
      {
        heading: 'Claim details',
        rows: [
          ['Claim number', claim.claimNumber],
          ['Policy number', claim.policyNumber || claim.policyId],
          ['Claimant', customer?.fullName || claim.customerId],
          ['Claim type', claim.claimType],
          ['Incident date', isoDay(claim.incidentDate)],
          ['Amount claimed', inr(claim.amount)],
        ],
      },
      {
        heading: 'Decision',
        rows: [
          ['Decision', approved ? 'APPROVED' : 'NOT APPROVED'],
          ...(approved ? [['Approved amount', inr(approvedAmount)]] : []),
        ],
        paragraphs: [`Reason: ${note}`],
      },
      {
        heading: 'Next steps',
        paragraphs: approved
          ? ['The approved amount will be paid to your registered bank account. You will be notified when the payout is complete.']
          : ['If you disagree with this decision, contact our grievance cell within 30 days, or use IRDAI\'s Bima Bharosa portal.'],
      },
    ],
  };
}

/** Render model for a public product wording. */
function wordingModel({ productCode, markdown }) {
  const { title, sections } = parseWording(markdown);
  return {
    docType: DOC_TYPES.POLICY_WORDING,
    title: title || `${productCode} policy wording`,
    subtitle: `Product code ${productCode} | Policy wording`,
    watermark: null,
    sections: sections.map((s) => ({
      heading: s.heading,
      paragraphs: s.blocks.filter((b) => b.type === 'p').map((b) => b.text),
      bullets: s.blocks.filter((b) => b.type === 'li').map((b) => b.text),
      // keep original order of paragraphs vs bullets
      blocks: s.blocks,
    })),
  };
}

module.exports = {
  EVIDENCE_CATEGORIES, MAX_EVIDENCE_BYTES, MAX_EVIDENCE_FILES, sniffContentType, evidenceBlobName,
  GENERATED_PREFIXES, isImportCandidate, titleFromBlobName,
  DOC_TYPES, VISIBILITY, docKeys, blobName, stableStringify, sourceHash, parseWording,
  scheduleModel, claimLetterModel, wordingModel, inr, isoDay,
};
