import { useState } from 'react';
import { api, day, inr } from '../../api/client.js';
import { useApi } from '../../hooks/useApi.js';
import { Badge, Card, Empty, ErrorNote, Field, PageHeader } from '../../components/ui.jsx';

const TABS = [['PENDING_UNDERWRITING', 'Waiting for underwriter'], ['PENDING_PAYMENT', 'Approved · awaiting payment'], ['DECLINED', 'Declined']];

export default function Applications() {
  const [tab, setTab] = useState('PENDING_UNDERWRITING');
  const { data, reload } = useApi(`/policies?status=${tab}&limit=100`, [tab]);
  const [openId, setOpenId] = useState(null);
  return (
    <>
      <PageHeader title="Applications" subtitle="Low-risk applications are approved automatically. The rest wait here for an underwriter." />
      <div className="tabs">{TABS.map(([k, l]) => <button key={k} className={tab === k ? 'tab active' : 'tab'} onClick={() => { setTab(k); setOpenId(null); }}>{l}</button>)}</div>
      <div className="grid-claims">
        <Card>
          {!data?.items.length ? <Empty>Nothing here.</Empty> : (
            <ul className="list">
              {data.items.map((p) => (
                <li key={p.id} className={`clickable ${openId === p.id ? 'selected' : ''}`} onClick={() => setOpenId(p.id)}>
                  <span><strong>{p.policyNumber}</strong><br /><span className="muted small">{p.productCode} · cover {inr(p.sumInsured)} · {day(p.createdAt)}</span></span>
                  <Badge value={p.status} />
                </li>
              ))}
            </ul>
          )}
        </Card>
        {openId ? <Application id={openId} onChange={() => { reload(); }} /> : <Card><Empty>Select an application.</Empty></Card>}
      </div>
    </>
  );
}

function Application({ id, onChange }) {
  const { data: p, reload } = useApi(`/policies/${id}`, [id]);
  const customer = useApi(p ? `/customers/${p.customerId}` : null, [p?.customerId]);
  const [note, setNote] = useState('');
  const [error, setError] = useState(null);
  if (!p) return <Card><p className="muted">Loading…</p></Card>;
  const u = p.underwriting;
  const c = customer.data;

  async function decide(decision) {
    setError(null);
    try {
      await api(`/policies/${id}/underwriting`, { method: 'POST', body: { decision, note } });
      await reload();
      onChange();
    } catch (e) {
      setError(e.message);
    }
  }

  return (
    <Card>
      <div className="row-between"><h3 style={{ margin: 0 }}>{p.policyNumber}</h3><Badge value={p.status} /></div>
      <table className="kv"><tbody>
        <tr><td>Applicant</td><td>{c ? `${c.fullName} · ${c.address?.city || '—'} · born ${c.dob || '—'}` : '…'}</td></tr>
        <tr><td>KYC</td><td><Badge value={c?.kyc?.status || '—'} /></td></tr>
        <tr><td>Plan</td><td>{p.productCode} · {p.termMonths} months</td></tr>
        <tr><td>Sum insured</td><td>{inr(p.sumInsured)}</td></tr>
        <tr><td>Premium</td><td>{inr(p.premium)}</td></tr>
      </tbody></table>
      {u && (
        <div className={`ai-panel rec-${u.riskLevel === 'LOW' ? 'APPROVE' : u.recommendation === 'DECLINE' ? 'REJECT' : 'REVIEW'}`}>
          <div className="row-between">
            <span className="row"><Badge value={u.riskLevel} /><strong>Risk score {u.score}</strong></span>
            <span className="muted small">city tier {u.cityTier.toLowerCase()} · suggested: {u.recommendation.toLowerCase()}</span>
          </div>
          <p>{u.summary}</p>
          <table className="factors"><tbody>
            {u.factors.map((f) => (
              <tr key={f.factor} className={f.points ? 'concern' : 'supports'}>
                <td className="imp">{f.points ? `+${f.points}` : '✓'}</td>
                <td><strong>{f.factor}</strong><div className="muted small">{f.detail}</div></td>
              </tr>
            ))}
          </tbody></table>
          <p className="muted small" style={{ marginBottom: 0 }}>{u.decidedBy ? `${u.decision.replace('_', ' ').toLowerCase()} by ${u.decidedBy === 'auto:underwriting' ? 'the rules engine' : u.decidedBy}${u.note ? ` — ${u.note}` : ''}` : 'Waiting for an underwriter'}</p>
        </div>
      )}
      {p.status === 'PENDING_UNDERWRITING' && (
        <>
          <Field label="Underwriting note (required)"><textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Medical history reviewed, no loading needed" /></Field>
          <div className="row">
            <button className="btn sm" disabled={note.trim().length < 3} onClick={() => decide('APPROVE')}>Approve application</button>
            <button className="btn sm ghost danger" disabled={note.trim().length < 3} onClick={() => decide('DECLINE')}>Decline</button>
          </div>
        </>
      )}
      <ErrorNote error={error} />
      <h4>History</h4>
      <ul className="timeline">{(p.history || []).map((h, i) => <li key={i}><strong>{h.to_status.replace(/_/g, ' ').toLowerCase()}</strong> <span className="muted small">{new Date(h.created_at).toLocaleString('en-IN')}</span>{h.reason && <div className="small muted">{h.reason}</div>}</li>)}</ul>
    </Card>
  );
}
