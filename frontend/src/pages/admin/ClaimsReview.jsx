import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, day, download, inr } from '../../api/client.js';
import { useApi } from '../../hooks/useApi.js';
import { useAuth } from '../../auth/AuthContext.jsx';
import { Badge, Card, Empty, ErrorNote, Field, PageHeader } from '../../components/ui.jsx';

const STATUSES = ['UNDER_REVIEW', 'SUBMITTED', 'APPROVED', 'REJECTED', 'PAID'];
const REC_LABEL = { APPROVE: 'AI suggests: approve', REVIEW: 'AI suggests: needs review', REJECT: 'AI suggests: reject' };
const TIER_TEXT = { TIER_1: 'up to ₹1 lakh — one officer', TIER_2: '₹1–5 lakh — one officer, never automatic', TIER_3: 'above ₹5 lakh — two different approvers' };
const IMPACT = { supports: '✓', concern: '!', neutral: '·' };
const pretty = (t) => String(t || '').replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());

export default function ClaimsReview() {
  const [params] = useSearchParams();
  const [status, setStatus] = useState('UNDER_REVIEW');
  const list = useApi(`/claims?status=${status}`, [status]);
  const [claim, setClaim] = useState(null);
  const { user } = useAuth();
  const [fraud, setFraud] = useState(null);
  const [policy, setPolicy] = useState(null);
  const [decision, setDecision] = useState({ note: '', approvedAmount: '' });
  const [error, setError] = useState(null);
  const [evidence, setEvidence] = useState([]);
  const [history, setHistory] = useState([]);
  const [rerun, setRerun] = useState(false);

  async function open(id) {
    setError(null);
    setFraud(null);
    const c = await api(`/claims/${id}`);
    setClaim(c);
    setDecision({ note: '', approvedAmount: c.amount });
    api(`/fraud/claims/${id}`).then(setFraud).catch(() => setFraud({ missing: true }));
    api(`/policies/${c.policyId}`).then(setPolicy).catch(() => setPolicy(null));
    api(`/documents?claimId=${id}&docType=CLAIM_EVIDENCE&limit=50`).then((d) => setEvidence(d.items || [])).catch(() => setEvidence([]));
    api(`/claims?customerId=${c.customerId}&limit=50`).then((h) => setHistory(h.filter((x) => x.id !== id))).catch(() => setHistory([]));
  }

  async function reassess() {
    setError(null);
    setRerun(true);
    try {
      await api(`/agent/claims/${claim.id}/assess`, { method: 'POST' });
      setClaim(await api(`/claims/${claim.id}`));
    } catch (e) {
      setError(e.message);
    } finally {
      setRerun(false);
    }
  }

  function applySuggestion() {
    const a = claim.aiAssessment;
    setDecision({
      approvedAmount: a.suggestedAmount ?? claim.amount,
      note: a.recommendation === 'REJECT' ? '' : `Claim reviewed. ${a.suggestedAmount != null && a.suggestedAmount < claim.amount ? `Approved ${inr(a.suggestedAmount)} of ${inr(claim.amount)} claimed as per policy terms.` : 'Approved in full.'}`,
    });
  }

  useEffect(() => {
    const id = params.get('open');
    if (id) open(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function decide(d) {
    setError(null);
    try {
      const r = await api(`/claims/${claim.id}/decision`, {
        method: 'POST',
        body: { decision: d, note: decision.note, ...(d === 'APPROVED' ? { approvedAmount: Number(decision.approvedAmount) } : {}) },
      });
      if (r.awaitingSecondApproval) { setClaim(await api(`/claims/${claim.id}`)); setDecision({ note: '', approvedAmount: '' }); list.reload(); return; }
      setClaim(null);
      list.reload();
    } catch (e) {
      setError(e.message);
    }
  }

  return (
    <>
      <PageHeader title="Claims review" subtitle="Tip: ask Ira to “review claim CLM-…” for an evidence summary" />
      <div className="tabs">
        {STATUSES.map((s) => <button key={s} className={s === status ? 'tab active' : 'tab'} onClick={() => setStatus(s)}>{s.replace('_', ' ')}</button>)}
      </div>
      <div className="grid-2">
        <Card>
          {!list.data?.length ? <Empty>No claims in this queue.</Empty> : (
            <table className="table">
              <thead><tr><th>Claim</th><th>Type</th><th>Amount</th><th>Risk</th><th>Filed</th></tr></thead>
              <tbody>
                {list.data.map((c) => (
                  <tr key={c.id} className={`clickable ${claim?.id === c.id ? 'selected' : ''}`} onClick={() => open(c.id)}>
                    <td>{c.claimNumber}</td><td>{c.claimType}</td><td>{inr(c.amount)}</td><td><span className="score">{c.fraudScore ?? '—'}</span></td><td>{day(c.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
        {claim && (
          <Card title={claim.claimNumber}>
            <table className="kv">
              <tbody>
                <tr><td>Status</td><td><Badge value={claim.status} /></td></tr>
                <tr><td>Approval authority</td><td><Badge value={claim.approvalTier} /> <span className="muted small">{TIER_TEXT[claim.approvalTier]}</span></td></tr>
                <tr><td>Type</td><td>{claim.claimType}</td></tr>
                <tr><td>Amount</td><td>{inr(claim.amount)}</td></tr>
                <tr><td>Incident</td><td>{claim.incidentDate}</td></tr>
                <tr><td>Policy</td><td>{claim.policyNumber} {policy && <span className="muted small">· SI {inr(policy.sumInsured)} · from {day(policy.startDate)}</span>}</td></tr>
              </tbody>
            </table>
            <p className="note">{claim.description}</p>

            <AiPanel a={claim.aiAssessment} open={['SUBMITTED', 'UNDER_REVIEW'].includes(claim.status)} busy={rerun} onRerun={reassess} onUse={applySuggestion} />

            <h4>Evidence ({evidence.length})</h4>
            {!evidence.length ? <p className="muted small">No documents uploaded by the customer.</p> : (
              <ul className="list files">
                {evidence.map((d) => (
                  <li key={d.id}>
                    <span><span className="file-ico">{d.contentType === 'application/pdf' ? 'PDF' : 'IMG'}</span> {d.originalName || d.title}<br /><span className="muted small">{pretty(d.category)} · {day(d.createdAt)}</span>
                      {d.validation?.checks?.some((c) => c.status !== 'PASS') && (
                        <ul className="doc-issues">{d.validation.checks.filter((c) => c.status !== 'PASS').map((c) => <li key={c.code} className={c.status.toLowerCase()}>{c.status === 'FAIL' ? '✗' : c.status === 'WARN' ? '!' : '–'} {c.label}{c.detail ? `: ${c.detail}` : ''}</li>)}</ul>
                      )}
                    </span>
                    <span className="row">{d.validation && <Badge value={`DOC_${d.validation.status}`} label={d.validation.status.replace('_', ' ')} />}<button className="link" onClick={() => download(`/documents/${d.id}/download`, d.originalName)}>Download</button></span>
                  </li>
                ))}
              </ul>
            )}

            <h4>Customer's claim history ({history.length})</h4>
            {!history.length ? <p className="muted small">No previous claims.</p> : (
              <table className="table compact"><tbody>
                {history.map((h) => <tr key={h.id}><td>{h.claimNumber}</td><td>{pretty(h.claimType)}</td><td>{inr(h.amount)}</td><td><Badge value={h.status} /></td><td>{day(h.createdAt)}</td></tr>)}
              </tbody></table>
            )}

            <h4>Fraud assessment</h4>
            {!fraud ? <p className="muted">Loading…</p> : fraud.missing ? <p className="muted">Not scored yet.</p> : (
              <div className="fraud">
                <div className="row"><span className="score big">{fraud.fraudScore}</span><Badge value={fraud.riskBand} /></div>
                <ul className="bullets">{(fraud.fraudReasons || []).map((r) => <li key={r}>{r}</li>)}</ul>
              </div>
            )}

            <h4>Timeline</h4>
            <ul className="timeline">{claim.timeline.map((t, i) => <li key={i}><strong>{t.type}</strong> <span className="muted small">{t.actor} · {new Date(t.at).toLocaleString('en-IN')}</span></li>)}</ul>

            {['SUBMITTED', 'UNDER_REVIEW'].includes(claim.status) && claim.firstApproval && (
              <div className="precheck warn">
                <strong>First approval given</strong> — {inr(claim.firstApproval.amount)} by {claim.firstApproval.by === user?.id ? 'you' : 'another approver'} on {new Date(claim.firstApproval.at).toLocaleString('en-IN')}.
                <p className="small" style={{ margin: '4px 0 0' }}>{claim.firstApproval.by === user?.id ? 'A different approver (e.g. senior@insureflow.io) must give the second approval.' : `Note: ${String(claim.firstApproval.note || '').replace(/\.$/, '')}. Your approval completes the decision.`}</p>
              </div>
            )}
            {['SUBMITTED', 'UNDER_REVIEW'].includes(claim.status) && (
              <div className="form">
                <Field label="Approved amount (₹)"><input type="number" value={decision.approvedAmount} onChange={(e) => setDecision({ ...decision, approvedAmount: e.target.value })} /></Field>
                <Field label="Decision note (sent to customer)"><textarea rows={3} value={decision.note} onChange={(e) => setDecision({ ...decision, note: e.target.value })} /></Field>
                <ErrorNote error={error} />
                <div className="row">
                  <button className="btn" disabled={decision.note.length < 5 || claim.firstApproval?.by === user?.id} onClick={() => decide('APPROVED')}>
                    {claim.approvalTier === 'TIER_3' ? (claim.firstApproval ? 'Give second approval' : 'Give first approval') : 'Approve'}
                  </button>
                  <button className="btn ghost danger" disabled={decision.note.length < 5} onClick={() => decide('REJECTED')}>Reject</button>
                </div>
              </div>
            )}
          </Card>
        )}
      </div>
    </>
  );
}

function AiPanel({ a, open, busy, onRerun, onUse }) {
  if (!a) {
    return (
      <div className="ai-panel pending">
        <div className="row-between"><strong>AI assessment</strong>{open && <button className="btn sm ghost" disabled={busy} onClick={onRerun}>{busy ? 'Assessing…' : 'Run AI assessment'}</button>}</div>
        <p className="muted small">Runs automatically after fraud scoring and whenever the customer uploads documents.</p>
      </div>
    );
  }
  return (
    <div className={`ai-panel rec-${a.recommendation}`}>
      <div className="row-between">
        <span className="row"><Badge value={a.recommendation} /><strong>{REC_LABEL[a.recommendation]}</strong></span>
        <span className="muted small">confidence {Math.round((a.confidence || 0) * 100)}%</span>
      </div>
      <div className="conf"><span style={{ width: `${Math.round((a.confidence || 0) * 100)}%` }} /></div>
      <p>{a.summary}</p>
      {a.suggestedAmount != null && <p className="small">Suggested payable amount: <strong>{inr(a.suggestedAmount)}</strong></p>}
      {a.factors?.length > 0 && (
        <table className="factors"><tbody>
          {a.factors.map((f, i) => (
            <tr key={i} className={f.impact}>
              <td className="imp">{IMPACT[f.impact] || '·'}</td>
              <td><strong>{f.factor}</strong><div>{f.finding}</div>{f.evidence && <div className="muted small">“{f.evidence}”</div>}</td>
            </tr>
          ))}
        </tbody></table>
      )}
      {a.missingDocuments?.length > 0 && <p className="small"><strong>Missing:</strong> {a.missingDocuments.join('; ')}</p>}
      {a.questionsForCustomer?.length > 0 && <p className="small"><strong>Ask the customer:</strong> {a.questionsForCustomer.join(' · ')}</p>}
      <p className="muted small">
        {a.model === 'rules-only' ? 'Rule checks only (no AI model available)' : `Model ${a.model}`} · {a.inputs?.evidenceFiles ?? 0} files ({a.inputs?.readableDocuments ?? 0} read) · {a.inputs?.priorClaims ?? 0} prior claims · KYC {a.inputs?.kycStatus || '—'} · {new Date(a.assessedAt).toLocaleString('en-IN')}
      </p>
      {open && (
        <div className="row">
          {a.recommendation !== 'REJECT' && <button className="btn sm" onClick={onUse}>Use AI suggestion</button>}
          <button className="btn sm ghost" disabled={busy} onClick={onRerun}>{busy ? 'Assessing…' : 'Re-run AI assessment'}</button>
        </div>
      )}
      <p className="muted small" style={{ marginBottom: 0 }}>The AI recommends; you decide. Check the evidence before approving or rejecting.</p>
    </div>
  );
}
