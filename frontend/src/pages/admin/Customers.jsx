import { useEffect, useState } from 'react';
import { api, day, download } from '../../api/client.js';
import { useApi } from '../../hooks/useApi.js';
import { Badge, Card, Empty, ErrorNote, Field, PageHeader } from '../../components/ui.jsx';

const CHECK_ICON = { PASS: '✓', WARN: '!', FAIL: '✗', SKIP: '–' };
const REC_LABEL = { VERIFY: 'AI suggests: verify', REVIEW: 'AI suggests: officer review', REJECT: 'AI suggests: reject' };

export default function Customers() {
  const [q, setQ] = useState('');
  const [kycStatus, setKycStatus] = useState('PENDING');
  const qs = new URLSearchParams({ ...(q && { q }), ...(kycStatus && { kycStatus }) }).toString();
  const { data, reload } = useApi(`/customers?${qs}`, [qs]);
  const [openId, setOpenId] = useState(null);

  return (
    <>
      <PageHeader title="Customers & KYC" subtitle="AI checks every KYC document; clear cases are decided automatically, the rest wait for you here" />
      <div className="row toolbar">
        <input placeholder="Search name or email" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={kycStatus} onChange={(e) => setKycStatus(e.target.value)}>
          <option value="">All KYC</option>
          {['PENDING', 'VERIFIED', 'REJECTED', 'NOT_SUBMITTED'].map((s) => <option key={s}>{s}</option>)}
        </select>
      </div>
      <div className="grid-claims">
        <Card>
          {!data?.items.length ? <Empty>No customers found.</Empty> : (
            <ul className="list">
              {data.items.map((c) => (
                <li key={c.id} className={`clickable ${openId === c.id ? 'selected' : ''}`} onClick={() => setOpenId(c.id)}>
                  <span><strong>{c.fullName}</strong><br /><span className="muted small">{c.email} · {c.address?.city || '—'} · joined {day(c.createdAt)}</span></span>
                  <span className="row">
                    {c.kyc?.ai && <Badge value={c.kyc.ai.recommendation} />}
                    <Badge value={c.kyc?.status || 'NOT_SUBMITTED'} />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        {openId ? <KycDetail id={openId} onChange={reload} /> : <Card><Empty>Select a customer to review their KYC.</Empty></Card>}
      </div>
    </>
  );
}

function KycDetail({ id, onChange }) {
  const { data: c, reload } = useApi(`/customers/${id}`, [id]);
  const [note, setNote] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setNote(''); setError(null); }, [id]);
  if (!c) return <Card><p className="muted">Loading…</p></Card>;
  const k = c.kyc || {};
  const ai = k.ai;

  async function decide(status) {
    setError(null);
    setBusy(true);
    try {
      await api(`/customers/${id}/kyc`, { method: 'PATCH', body: { status, note: note || undefined } });
      await reload();
      onChange();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function reassess() {
    setError(null);
    try {
      await api(`/customers/${id}/kyc/reassess`, { method: 'POST' });
      setTimeout(reload, 4000);
    } catch (e) {
      setError(e.message);
    }
  }

  return (
    <Card>
      <div className="row-between"><h3 style={{ margin: 0 }}>{c.fullName}</h3><Badge value={k.status || 'NOT_SUBMITTED'} /></div>
      <table className="kv"><tbody>
        <tr><td>Email</td><td>{c.email}</td></tr>
        <tr><td>Date of birth</td><td>{c.dob || '—'}</td></tr>
        <tr><td>City</td><td>{c.address?.city || '—'}</td></tr>
        <tr><td>Document</td><td>{k.documentType ? `${k.documentType} ${k.documentNumberMasked}` : '—'}</td></tr>
        <tr><td>Submitted</td><td>{k.submittedAt ? new Date(k.submittedAt).toLocaleString('en-IN') : '—'}</td></tr>
        {k.reviewedBy && <tr><td>Decided by</td><td>{k.automated ? 'Automatic (AI verifier)' : k.reviewedBy} · {new Date(k.reviewedAt).toLocaleString('en-IN')}</td></tr>}
      </tbody></table>
      {k.documentId && <button className="link" onClick={() => download(`/documents/${k.documentId}/download`, `kyc-${k.documentType}`)}>Download uploaded document</button>}

      {ai ? (
        <div className={`ai-panel rec-${ai.recommendation === 'VERIFY' ? 'APPROVE' : ai.recommendation}`}>
          <div className="row-between">
            <span className="row"><Badge value={ai.recommendation} /><strong>{REC_LABEL[ai.recommendation]}</strong></span>
            <span className="muted small">confidence {Math.round((ai.confidence || 0) * 100)}%</span>
          </div>
          <p>{ai.summary}</p>
          <h4>Document checks</h4>
          <table className="factors"><tbody>
            {ai.checks.map((ch) => (
              <tr key={ch.code} className={ch.status === 'PASS' ? 'supports' : ch.status === 'FAIL' ? 'concern' : ''}>
                <td className="imp">{CHECK_ICON[ch.status]}</td>
                <td><strong>{ch.label}</strong>{ch.detail && <div className="muted small">{ch.detail}</div>}{ch.rule && <div className="rule-ref">Rule {ch.rule}</div>}</td>
              </tr>
            ))}
          </tbody></table>
          <h4>History <Badge value={`RISK_${ai.history?.riskLevel || 'NONE'}`} /></h4>
          {ai.history?.items?.length ? <ul className="bullets small">{ai.history.items.map((h) => <li key={h}>{h}</li>)}</ul> : <p className="small muted">No adverse history found (claims, policies, earlier KYC, industry registry).</p>}
          {ai.customerMessage && <p className="small"><strong>Message shown to the customer:</strong> {ai.customerMessage}</p>}
          {ai.rules?.length > 0 && (
            <details className="rules-applied"><summary className="small"><strong>KYC rules applied ({ai.rules.length})</strong> — from the KYC rulebook (RAG)</summary>
              {ai.rules.map((r) => <div key={r.rule} className="small"><strong>{r.rule}</strong><p className="quote-clause">{r.text}</p></div>)}
            </details>
          )}
          <p className="muted small" style={{ marginBottom: 0 }}>
            {ai.model === 'rules-only' ? 'Rule checks only (no AI model)' : `Model ${ai.model}`} · {new Date(ai.assessedAt).toLocaleString('en-IN')}
            {ai.decision && ` · ${ai.decision === 'REFER' ? 'sent to KYC officer' : `decided automatically (${ai.decisionReason})`}`}
          </p>
        </div>
      ) : k.status === 'PENDING' ? (
        <div className="ai-panel pending"><strong>AI verification running…</strong><p className="muted small">Refresh in a few seconds, or re-run it if the AI was unavailable.</p></div>
      ) : null}

      {k.status && k.status !== 'NOT_SUBMITTED' && (
        <>
          <h4>{k.status === 'PENDING' ? 'Your decision' : 'Override the decision'}</h4>
          <Field label={k.status === 'PENDING' ? 'Note to the customer (optional for verify)' : 'Reason for the override (required)'}>
            <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder={k.status === 'PENDING' ? 'e.g. Name on PAN matches after marriage certificate check' : ''} />
          </Field>
          <div className="row">
            {k.status !== 'VERIFIED' && <button className="btn sm" disabled={busy} onClick={() => decide('VERIFIED')}>Verify KYC</button>}
            {k.status !== 'REJECTED' && <button className="btn sm ghost danger" disabled={busy} onClick={() => decide('REJECTED')}>Reject KYC</button>}
            {k.status === 'PENDING' && <button className="btn sm ghost" onClick={reassess}>Re-run AI check</button>}
          </div>
        </>
      )}
      <ErrorNote error={error} />
      {c.kycHistory?.length > 0 && (
        <>
          <h4>Earlier KYC attempts</h4>
          <ul className="bullets small">{c.kycHistory.map((h, i) => <li key={i}>{h.status}{h.documentType ? ` · ${h.documentType}` : ''}{h.note ? ` — ${h.note}` : ''}{h.overriddenBy ? ' (overridden)' : ''}</li>)}</ul>
        </>
      )}
    </Card>
  );
}
