import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, day, download, inr, upload } from '../../api/client.js';
import { useApi } from '../../hooks/useApi.js';
import { Badge, Card, Empty, ErrorNote, Field, PageHeader } from '../../components/ui.jsx';

const TYPES = {
  HEALTH: ['HOSPITALISATION', 'DAY_CARE', 'OTHER'],
  MOTOR: ['ACCIDENT', 'THEFT', 'NATURAL_CALAMITY', 'THIRD_PARTY', 'OTHER'],
  LIFE: ['DEATH', 'TERMINAL_ILLNESS'],
  TRAVEL: ['MEDICAL_EMERGENCY', 'TRIP_DELAY', 'BAGGAGE_LOSS', 'OTHER'],
};

// Mirrors agent-service app/claims.py REQUIRED_EVIDENCE: each inner list = "one of these".
const REQUIRED = {
  'HEALTH:HOSPITALISATION': [['DISCHARGE_SUMMARY'], ['HOSPITAL_BILL'], ['MEDICAL_REPORT']],
  'HEALTH:DAY_CARE': [['HOSPITAL_BILL'], ['MEDICAL_REPORT', 'DISCHARGE_SUMMARY']],
  'MOTOR:ACCIDENT': [['ACCIDENT_REPORT'], ['PHOTO'], ['REPAIR_ESTIMATE']],
  'MOTOR:NATURAL_CALAMITY': [['PHOTO'], ['ACCIDENT_REPORT', 'REPAIR_ESTIMATE']],
  'MOTOR:THEFT': [['FIR']],
  'MOTOR:THIRD_PARTY': [['FIR', 'ACCIDENT_REPORT']],
  'LIFE:DEATH': [['DEATH_CERTIFICATE'], ['MEDICAL_REPORT']],
  'LIFE:TERMINAL_ILLNESS': [['MEDICAL_REPORT']],
  'TRAVEL:MEDICAL_EMERGENCY': [['MEDICAL_REPORT'], ['HOSPITAL_BILL']],
  'TRAVEL:BAGGAGE_LOSS': [['TRAVEL_DOCUMENT']],
  'TRAVEL:TRIP_DELAY': [['TRAVEL_DOCUMENT']],
};
const CATEGORY = {
  MEDICAL_REPORT: 'Medical report / prescription', DISCHARGE_SUMMARY: 'Hospital discharge summary',
  HOSPITAL_BILL: 'Hospital bill / pharmacy receipts', ACCIDENT_REPORT: 'Accident / surveyor report', FIR: 'Police FIR',
  PHOTO: 'Photos of damage or injury', DEATH_CERTIFICATE: 'Death certificate',
  TRAVEL_DOCUMENT: 'Travel / airline documents (PIR, delay letter)', REPAIR_ESTIMATE: 'Garage repair estimate / invoice',
  OTHER: 'Other supporting document',
};
const ACCEPT = 'application/pdf,image/jpeg,image/png';
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_FILES = 15;
const pretty = (t) => String(t).replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
const kb = (n) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`);

function checklist(product, type, categories) {
  return (REQUIRED[`${product}:${type}`] || []).map((alts) => ({
    label: alts.map((a) => CATEGORY[a]).join(' or '), alts, done: alts.some((a) => categories.has(a)),
  }));
}

function validateFile(f) {
  if (!['application/pdf', 'image/jpeg', 'image/png'].includes(f.type)) return `${f.name}: only PDF, JPG or PNG`;
  if (f.size > MAX_BYTES) return `${f.name}: larger than 10 MB`;
  return null;
}

/* ───────────────────────────── page ───────────────────────────── */
export default function MyClaims() {
  const claims = useApi('/claims');
  const [mode, setMode] = useState('list'); // list | new
  const [openId, setOpenId] = useState(null);

  return (
    <>
      <PageHeader
        title="Claims"
        subtitle="File a claim with your documents and follow every step"
        action={mode === 'list' ? <button className="btn" onClick={() => setMode('new')}>+ File a new claim</button> : null}
      />
      {mode === 'new' ? (
        <ClaimWizard
          priorClaims={claims.data || []}
          onCancel={() => setMode('list')}
          onDone={(id) => { claims.reload(); setMode('list'); setOpenId(id); }}
        />
      ) : (
        <div className="grid-claims">
          <Card title="Your claims">
            {!claims.data?.length ? <Empty>No claims yet. Use “File a new claim” to start.</Empty> : (
              <ul className="list">
                {claims.data.map((c) => (
                  <li key={c.id} className={`clickable ${openId === c.id ? 'selected' : ''}`} onClick={() => setOpenId(c.id)}>
                    <span><strong>{c.claimNumber}</strong><br /><span className="muted small">{pretty(c.claimType)} · {inr(c.amount)} · {day(c.createdAt)}</span></span>
                    <Badge value={c.status} />
                  </li>
                ))}
              </ul>
            )}
          </Card>
          {openId ? <ClaimDetail id={openId} onChange={claims.reload} /> : <Card><Empty>Select a claim to see its progress and documents.</Empty></Card>}
        </div>
      )}
    </>
  );
}

/* ───────────────────────────── wizard ───────────────────────────── */
const STEPS = ['Policy', 'What happened', 'Documents', 'Review & submit'];

function ClaimWizard({ priorClaims, onCancel, onDone }) {
  const policies = useApi('/policies?status=ACTIVE');
  const me = useApi('/customers/me');
  const [step, setStep] = useState(0);
  const [form, setForm] = useState({ policyId: '', claimType: '', amount: '', incidentDate: '', place: '', description: '' });
  const [files, setFiles] = useState([]); // { file, category, error? }
  const [category, setCategory] = useState('');
  const [declared, setDeclared] = useState(false);
  const [error, setError] = useState(null);
  const [progress, setProgress] = useState(null); // { claim, uploads: [{name, state}], check }
  const [cause, setCause] = useState({ cause: 'OTHER', preExisting: false });
  const [cover, setCover] = useState(null); // { loading } | coverage result | { error }
  const active = policies.data?.items || [];
  const policy = active.find((p) => p.id === form.policyId);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const list = useMemo(() => checklist(policy?.productCode, form.claimType, new Set(files.map((f) => f.category))), [policy, form.claimType, files]);
  const firstMissing = list.find((r) => !r.done);
  const today = new Date().toISOString().slice(0, 10);
  const dateProblem = !form.incidentDate || !policy ? null
    : form.incidentDate < day(policy.startDate) ? `Your policy started on ${day(policy.startDate)}. Incidents before that date aren't covered by this policy.`
      : form.incidentDate > today ? "The incident date can't be in the future."
        : form.incidentDate > day(policy.endDate) ? `Your policy ended on ${day(policy.endDate)}.` : null;

  useEffect(() => { if (firstMissing && !category) setCategory(firstMissing.alts[0]); }, [firstMissing, category]);

  function addFiles(e) {
    const picked = [...e.target.files];
    e.target.value = '';
    const errs = [];
    const next = [...files];
    for (const f of picked) {
      const bad = validateFile(f);
      if (bad) errs.push(bad);
      else if (next.length >= MAX_FILES) errs.push(`At most ${MAX_FILES} files per claim`);
      else next.push({ file: f, category: category || 'OTHER' });
    }
    setFiles(next);
    setError(errs.length ? errs.join(' · ') : null);
    const remaining = checklist(policy?.productCode, form.claimType, new Set(next.map((f) => f.category))).find((r) => !r.done);
    setCategory(remaining ? remaining.alts[0] : 'OTHER');
  }

  const canNext = [
    () => policy && form.claimType,
    () => Number(form.amount) > 0 && Number(form.amount) <= Number(policy?.sumInsured) && form.incidentDate && !dateProblem && form.description.trim().length >= 20,
    () => true,
    () => declared,
  ][step]();

  async function checkCover() {
    setCover({ loading: true });
    const body = { claimType: form.claimType, incidentDate: form.incidentDate, amount: Number(form.amount), cause: cause.cause,
      condition: form.description.slice(0, 300), preExisting: cause.preExisting };
    try {
      setCover(await api(`/agent/policies/${form.policyId}/coverage`, { method: 'POST', body }));
    } catch {
      try { // the AI service is optional: the rules alone still answer
        setCover(await api(`/policies/${form.policyId}/coverage-check`, { method: 'POST', body }));
      } catch (err) {
        setCover({ error: err.message });
      }
    }
  }

  async function submit() {
    setError(null);
    const description = form.place.trim() ? `${form.description.trim()}\nPlace: ${form.place.trim()}` : form.description.trim();
    let claim;
    try {
      claim = await api('/claims', { method: 'POST', body: { policyId: form.policyId, claimType: form.claimType, amount: Number(form.amount), incidentDate: form.incidentDate, description } });
    } catch (err) {
      setError(err.message);
      return;
    }
    const uploads = files.map((f) => ({ name: f.file.name, category: f.category, state: 'waiting' }));
    setProgress({ claim, uploads: [...uploads], check: 'waiting' });
    for (let i = 0; i < files.length; i += 1) {
      uploads[i].state = 'uploading';
      setProgress((p) => ({ ...p, uploads: [...uploads] }));
      try {
        await upload(`/documents/claims/${claim.id}/evidence?category=${files[i].category}&filename=${encodeURIComponent(files[i].file.name)}`, files[i].file);
        uploads[i].state = 'done';
      } catch (err) {
        uploads[i].state = `failed: ${err.message}`;
      }
      setProgress((p) => ({ ...p, uploads: [...uploads] }));
    }
    setProgress((p) => ({ ...p, check: 'running' }));
    try {
      const r = await api(`/agent/claims/${claim.id}/assess`, { method: 'POST' });
      setProgress((p) => ({ ...p, check: r }));
    } catch {
      setProgress((p) => ({ ...p, check: 'later' }));
    }
  }

  if (progress) return <Submitted progress={progress} onDone={() => onDone(progress.claim.id)} />;

  return (
    <Card className="wizard">
      <ol className="stepper">
        {STEPS.map((s, i) => <li key={s} className={i === step ? 'on' : i < step ? 'done' : ''}><b>{i < step ? '✓' : i + 1}</b>{s}</li>)}
      </ol>

      {step === 0 && (
        <div className="wizard-body">
          <h3>Which policy is this claim for?</h3>
          {policies.loading ? <p className="muted">Loading…</p> : !active.length ? (
            <Empty>You need an active policy to file a claim. <Link to="/app/quote">Get a quote</Link></Empty>
          ) : (
            <div className="choice-grid">
              {active.map((p) => (
                <button type="button" key={p.id} className={`choice ${form.policyId === p.id ? 'on' : ''}`} onClick={() => setForm({ ...form, policyId: p.id, claimType: '' })}>
                  <strong>{p.policyNumber}</strong>
                  <span className="muted small">{p.productCode} · cover {inr(p.sumInsured)} · till {day(p.endDate)}</span>
                </button>
              ))}
            </div>
          )}
          {policy && (
            <>
              <h3>What kind of claim?</h3>
              <div className="chips">
                {TYPES[policy.productCode].map((t) => <button type="button" key={t} className={`chip ${form.claimType === t ? 'on' : ''}`} onClick={() => setForm({ ...form, claimType: t })}>{pretty(t)}</button>)}
              </div>
            </>
          )}
        </div>
      )}

      {step === 1 && (
        <div className="wizard-body form">
          <h3>Tell us what happened</h3>
          <div className="row">
            <Field label="Claim amount (₹)" hint={`Up to ${inr(policy.sumInsured)}`}><input type="number" min="1" max={policy.sumInsured} value={form.amount} onChange={set('amount')} /></Field>
            <Field label="Date of incident" hint={`Policy period ${day(policy.startDate)} – ${day(policy.endDate)}`}><input type="date" min={day(policy.startDate)} max={new Date().toISOString().slice(0, 10)} value={form.incidentDate} onChange={set('incidentDate')} /></Field>
          </div>
          {dateProblem && <div className="error">{dateProblem}</div>}
          <Field label={policy.productCode === 'HEALTH' ? 'Hospital name & city' : policy.productCode === 'MOTOR' ? 'Where did it happen?' : 'Place'} hint="Optional"><input value={form.place} onChange={set('place')} /></Field>
          <Field label="Describe what happened" hint={`${form.description.trim().length}/20 characters minimum — dates, diagnosis or how the damage happened`}>
            <textarea rows={5} value={form.description} onChange={set('description')} />
          </Field>
          {['HEALTH', 'TRAVEL'].includes(policy.productCode) && (
            <div className="row">
              <Field label="What caused it?">
                <select value={cause.cause} onChange={(e) => setCause({ ...cause, cause: e.target.value })}>
                  <option value="ACCIDENT">An accident / injury</option><option value="ILLNESS">An illness</option><option value="OTHER">Something else</option>
                </select>
              </Field>
              {policy.productCode === 'HEALTH' && <label className="check" style={{ alignSelf: 'end', marginBottom: 12 }}><input type="checkbox" checked={cause.preExisting} onChange={(e) => setCause({ ...cause, preExisting: e.target.checked })} /> I had this condition before buying the policy</label>}
            </div>
          )}
          <div className="cover-check">
            <button type="button" className="btn sm ghost" disabled={!canNext || cover?.loading} onClick={checkCover}>{cover?.loading ? 'Checking your policy…' : 'Check my cover first'}</button>
            <span className="muted small">Optional — see if this is covered and which policy clause applies, before you upload anything.</span>
          </div>
          {cover && !cover.loading && <CoverResult r={cover} />}
        </div>
      )}

      {step === 2 && (
        <div className="wizard-body">
          <h3>Upload your documents</h3>
          <p className="muted">PDF, JPG or PNG, up to 10 MB each. Clear photos from your phone are fine.</p>
          {list.length > 0 && (
            <ul className="checklist">
              {list.map((r) => <li key={r.label} className={r.done ? 'done' : ''}><span>{r.done ? '✓' : '○'}</span>{r.label}</li>)}
            </ul>
          )}
          <div className="upload-row">
            <Field label="Document type">
              <select value={category} onChange={(e) => setCategory(e.target.value)}>
                {Object.entries(CATEGORY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </Field>
            <label className="dropzone">
              <input type="file" accept={ACCEPT} multiple onChange={addFiles} />
              <strong>Choose files</strong><span className="muted small">or drop them here</span>
            </label>
          </div>
          <ErrorNote error={error} />
          {files.length > 0 && (
            <ul className="list files">
              {files.map((f, i) => (
                <li key={`${f.file.name}-${i}`}>
                  <span><span className="file-ico">{f.file.type === 'application/pdf' ? 'PDF' : 'IMG'}</span> {f.file.name} <span className="muted small">· {kb(f.file.size)}</span></span>
                  <span className="row">
                    <select value={f.category} onChange={(e) => setFiles(files.map((x, j) => (j === i ? { ...x, category: e.target.value } : x)))}>
                      {Object.entries(CATEGORY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                    <button type="button" className="link" onClick={() => setFiles(files.filter((_, j) => j !== i))}>Remove</button>
                  </span>
                </li>
              ))}
            </ul>
          )}
          {firstMissing && <p className="hint-warn">You can submit now and add the rest later, but we can't process the claim until we have: {list.filter((r) => !r.done).map((r) => r.label).join('; ')}.</p>}
        </div>
      )}

      {step === 3 && (
        <div className="wizard-body">
          <h3>Check everything before you submit</h3>
          <div className="review-grid">
            <section>
              <h4>1 · Your details</h4>
              {!me.data ? <p className="muted">Loading…</p> : (
                <table className="kv"><tbody>
                  <tr><td>Name</td><td>{me.data.fullName}</td></tr>
                  <tr><td>Date of birth</td><td>{me.data.dob || <span className="warn-text">Missing</span>}</td></tr>
                  <tr><td>City</td><td>{me.data.address?.city || <span className="warn-text">Missing</span>}</td></tr>
                  <tr><td>KYC</td><td><Badge value={me.data.kyc?.status || 'NOT_SUBMITTED'} /></td></tr>
                  <tr><td>Nominees</td><td>{me.data.nominees?.length || 0}</td></tr>
                </tbody></table>
              )}
              {me.data && me.data.kyc?.status !== 'VERIFIED' && <p className="hint-warn small">Payouts need verified KYC. <Link to="/app/profile">Complete it in Profile</Link>.</p>}
            </section>
            <section>
              <h4>2 · Policy</h4>
              <table className="kv"><tbody>
                <tr><td>Policy</td><td>{policy.policyNumber}</td></tr>
                <tr><td>Plan</td><td>{policy.productCode}</td></tr>
                <tr><td>Sum insured</td><td>{inr(policy.sumInsured)}</td></tr>
                <tr><td>Period</td><td>{day(policy.startDate)} – {day(policy.endDate)}</td></tr>
              </tbody></table>
            </section>
            <section>
              <h4>3 · Claim</h4>
              <table className="kv"><tbody>
                <tr><td>Type</td><td>{pretty(form.claimType)}</td></tr>
                <tr><td>Amount</td><td>{inr(form.amount)}</td></tr>
                <tr><td>Incident</td><td>{form.incidentDate}</td></tr>
              </tbody></table>
              <p className="note small">{form.description}</p>
            </section>
            <section>
              <h4>4 · Documents ({files.length})</h4>
              {!files.length ? <p className="muted small">None attached.</p> : <ul className="bullets small">{files.map((f, i) => <li key={i}>{f.file.name} — {CATEGORY[f.category]}</li>)}</ul>}
              <h4>5 · Previous claims</h4>
              <p className="small">{priorClaims.length ? `${priorClaims.length} earlier claim${priorClaims.length > 1 ? 's' : ''} on your account.` : 'No earlier claims.'}</p>
            </section>
          </div>
          <label className="declare"><input type="checkbox" checked={declared} onChange={(e) => setDeclared(e.target.checked)} /> I declare that the information and documents are true and complete. I understand InsureFlow may verify them, and that an AI assistant checks documents before a claims officer decides.</label>
          <ErrorNote error={error} />
        </div>
      )}

      <div className="wizard-foot">
        <button type="button" className="btn ghost" onClick={step ? () => setStep(step - 1) : onCancel}>{step ? 'Back' : 'Cancel'}</button>
        {step < 3
          ? <button type="button" className="btn" disabled={!canNext} onClick={() => { setError(null); setStep(step + 1); }}>Continue</button>
          : <button type="button" className="btn accent" disabled={!canNext} onClick={submit}>Submit claim</button>}
      </div>
    </Card>
  );
}

function Submitted({ progress, onDone }) {
  const { claim, uploads, check } = progress;
  const uploading = uploads.some((u) => ['waiting', 'uploading'].includes(u.state));
  return (
    <Card className="wizard">
      <div className="success-head">
        <span className="big-tick">✓</span>
        <div><h3>Claim {claim.claimNumber} submitted</h3><p className="muted">We've sent you a confirmation. You can track it under Claims.</p></div>
      </div>
      {uploads.length > 0 && (
        <>
          <h4>Documents</h4>
          <ul className="list files">{uploads.map((u, i) => <li key={i}><span>{u.name}</span><span className={`small ${u.state === 'done' ? 'ok-text' : u.state.startsWith('failed') ? 'warn-text' : 'muted'}`}>{u.state === 'done' ? 'Uploaded' : u.state}</span></li>)}</ul>
        </>
      )}
      <h4>Document check</h4>
      {uploading || check === 'waiting' ? <p className="muted">Waiting for uploads…</p>
        : check === 'running' ? <p className="muted">Checking your documents…</p>
          : check === 'later' ? <p className="muted">We'll check your documents shortly and notify you if anything is missing.</p>
            : <Precheck result={{ status: check.missingDocuments?.length ? 'DOCUMENTS_NEEDED' : 'DOCUMENTS_COMPLETE', missingDocuments: check.missingDocuments || [], questionsForCustomer: check.questionsForCustomer || [] }} />}
      <div className="wizard-foot"><span /><button className="btn" onClick={onDone}>View my claim</button></div>
    </Card>
  );
}

const CLIENT_DOC_LABEL = { VALID: 'Checked', PENDING: 'Checking', NEEDS_REVIEW: 'Team review', SUSPICIOUS: 'Under review', INVALID: 'Under review' };
const VERDICT = { COVERED: ['ok', 'Looks covered'], PARTLY_COVERED: ['warn', 'Partly covered'], NOT_COVERED: ['bad', "Doesn't look covered"] };

function CoverResult({ r }) {
  if (r.error) return <ErrorNote error={r.error} />;
  const [tone, label] = VERDICT[r.verdict] || ['warn', r.verdict];
  return (
    <div className={`precheck ${tone}`}>
      <strong>{label}</strong>{r.maxPayable > 0 && <span className="small"> · up to {inr(r.maxPayable)} may be payable</span>}
      {r.explanation && <p className="small" style={{ margin: '6px 0' }}>{r.explanation}</p>}
      <ul className="cover-checks">
        {r.checks.map((c) => (
          <li key={c.code} className={c.status.toLowerCase()}>
            <span>{{ PASS: '✓', WARN: '!', FAIL: '✗' }[c.status]}</span>
            <div><strong>{c.label}</strong> — {c.detail}
              {c.wording && <details><summary className="small">Policy wording: {c.wording.heading}</summary><p className="small quote-clause">{c.wording.text}</p></details>}
            </div>
          </li>
        ))}
      </ul>
      <p className="small muted" style={{ margin: 0 }}>Indicative check — the final decision is made on your claim and documents. You can still file the claim.</p>
    </div>
  );
}

function Precheck({ result }) {
  if (!result) return <p className="muted small">Not checked yet.</p>;
  const ok = result.status === 'DOCUMENTS_COMPLETE';
  return (
    <div className={`precheck ${ok ? 'ok' : 'warn'}`}>
      <strong>{ok ? 'All the documents we need are here.' : 'We still need a few documents'}</strong>
      {!ok && <ul className="bullets small">{result.missingDocuments.map((m) => <li key={m}>{m}</li>)}</ul>}
      {result.questionsForCustomer?.length > 0 && (
        <>
          <p className="small" style={{ margin: '8px 0 2px' }}>Questions from our team — answer them in a note or an extra document:</p>
          <ul className="bullets small">{result.questionsForCustomer.map((q) => <li key={q}>{q}</li>)}</ul>
        </>
      )}
      {ok && <p className="small muted" style={{ margin: '6px 0 0' }}>A claims officer will review your claim. You'll be notified of the decision.</p>}
    </div>
  );
}

/* ───────────────────────────── claim detail ───────────────────────────── */
const TRACK = ['SUBMITTED', 'UNDER_REVIEW', 'DECIDED', 'PAID'];
const EVENT_LABEL = { SENIOR_REVIEW: 'Senior review', FILED: 'Claim filed', DOCUMENTS_CHECKED: 'Documents checked', STATUS_UNDER_REVIEW: 'Under review', STATUS_APPROVED: 'Approved', STATUS_REJECTED: 'Not approved', STATUS_PAID: 'Paid' };

function ClaimDetail({ id, onChange }) {
  const claim = useApi(`/claims/${id}`, [id]);
  const docs = useApi(`/documents?claimId=${id}&docType=CLAIM_EVIDENCE&limit=50`, [id]);
  const [category, setCategory] = useState('');
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const c = claim.data;
  if (!c) return <Card>{claim.error ? <ErrorNote error={claim.error} /> : <p className="muted">Loading…</p>}</Card>;
  const open = ['SUBMITTED', 'UNDER_REVIEW'].includes(c.status);
  const stage = c.status === 'PAID' ? 3 : ['APPROVED', 'REJECTED'].includes(c.status) ? 2 : c.status === 'UNDER_REVIEW' ? 1 : 0;
  const items = docs.data?.items || [];

  async function addFiles(e) {
    const picked = [...e.target.files];
    e.target.value = '';
    setError(null);
    setBusy('upload');
    try {
      for (const f of picked) {
        const bad = validateFile(f);
        if (bad) throw new Error(bad);
        await upload(`/documents/claims/${id}/evidence?category=${category || 'OTHER'}&filename=${encodeURIComponent(f.name)}`, f);
      }
      docs.reload();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  }

  async function recheck() {
    setError(null);
    setBusy('check');
    try {
      await api(`/agent/claims/${id}/assess`, { method: 'POST' });
      await claim.reload();
      onChange?.();
    } catch (err) {
      setError(err.status === 503 ? 'The document check is unavailable right now — please try again later.' : err.message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card>
      <div className="row-between"><h3 style={{ margin: 0 }}>{c.claimNumber}</h3><Badge value={c.status} /></div>
      <ol className="tracker">
        {TRACK.map((t, i) => <li key={t} className={i < stage ? 'done' : i === stage ? 'on' : ''}><span />{t === 'DECIDED' ? (c.status === 'REJECTED' ? 'Not approved' : 'Approved') : pretty(t)}</li>)}
      </ol>
      <table className="kv"><tbody>
        <tr><td>Type</td><td>{pretty(c.claimType)}</td></tr>
        <tr><td>Claimed</td><td>{inr(c.amount)}</td></tr>
        {c.approvedAmount != null && <tr><td>Approved</td><td><strong>{inr(c.approvedAmount)}</strong></td></tr>}
        <tr><td>Incident</td><td>{c.incidentDate}</td></tr>
        <tr><td>Policy</td><td>{c.policyNumber}</td></tr>
      </tbody></table>
      {c.decisionNote && <p className="note">{c.decisionNote}</p>}

      {open && (
        <>
          <h4>Document check</h4>
          <Precheck result={c.aiPrecheck} />
          <button className="btn sm ghost" style={{ marginTop: 8 }} disabled={busy} onClick={recheck}>{busy === 'check' ? 'Checking…' : 'Check my documents'}</button>
        </>
      )}

      <h4>Documents ({items.length})</h4>
      {!items.length ? <p className="muted small">No documents uploaded.</p> : (
        <ul className="list files">
          {items.map((d) => (
            <li key={d.id}>
              <span><span className="file-ico">{d.contentType === 'application/pdf' ? 'PDF' : 'IMG'}</span> {d.originalName || d.title}<br /><span className="muted small">{CATEGORY[d.category] || 'Document'} · {day(d.createdAt)}{d.validation && ` · ${d.validation.message}`}</span></span>
              <span className="row">{d.validation && <Badge value={`DOC_${d.validation.status}`} label={CLIENT_DOC_LABEL[d.validation.status]} />}<button className="link" onClick={() => download(`/documents/${d.id}/download`, d.originalName)}>Download</button></span>
            </li>
          ))}
        </ul>
      )}
      {open && (
        <div className="upload-row compact">
          <select value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">Document type…</option>
            {Object.entries(CATEGORY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <label className={`btn sm ${!category || busy ? 'disabled' : ''}`}>
            <input type="file" hidden accept={ACCEPT} multiple disabled={!category || !!busy} onChange={addFiles} />
            {busy === 'upload' ? 'Uploading…' : 'Add documents'}
          </label>
        </div>
      )}
      <ErrorNote error={error} />

      <h4>Timeline</h4>
      <ul className="timeline">
        {c.timeline.map((t, i) => (
          <li key={i}><strong>{EVENT_LABEL[t.type] || pretty(t.type.replace('STATUS_', ''))}</strong> <span className="muted small">{new Date(t.at).toLocaleString('en-IN')}</span>
            {t.detail && <div className="small muted">{t.detail}</div>}</li>
        ))}
      </ul>
    </Card>
  );
}
