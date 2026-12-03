import { useState } from 'react';
import { api, day, download, inr } from '../../api/client.js';
import { useApi } from '../../hooks/useApi.js';
import { Badge, Card, Empty, ErrorNote, Loading, PageHeader } from '../../components/ui.jsx';

export default function MyPolicies() {
  const { data, loading, error, reload } = useApi('/policies');
  const [selected, setSelected] = useState(null);
  const [docs, setDocs] = useState({ schedule: null, wording: null });
  const [err, setErr] = useState(null);

  async function open(id) {
    setErr(null);
    const policy = await api(`/policies/${id}`);
    setSelected(policy);
    // PDFs live in document-service (Azure Blob Storage); a failure there must not break the policy view
    const [own, wordings] = await Promise.all([
      api(`/documents?policyId=${policy.id}&docType=POLICY_SCHEDULE`).catch(() => ({ items: [] })),
      api('/documents?docType=POLICY_WORDING').catch(() => ({ items: [] })),
    ]);
    setDocs({ schedule: own.items[0] || null, wording: wordings.items.find((w) => w.productCode === policy.productCode) || null });
  }
  async function getPdf(doc) {
    setErr(null);
    try {
      await download(doc.downloadPath.replace(/^\/api/, ''), `${doc.title}.pdf`);
    } catch (e) {
      setErr(e.message);
    }
  }
  async function cancel(id) {
    const reason = window.prompt('Reason for cancelling?');
    if (!reason) return;
    try {
      await api(`/policies/${id}/cancel`, { method: 'POST', body: { reason } });
      setSelected(null);
      reload();
    } catch (e) {
      setErr(e.message);
    }
  }

  if (loading) return <Loading />;
  return (
    <>
      <PageHeader title="My policies" />
      <ErrorNote error={error || err} />
      {!data?.items.length ? <Empty>You don't have any policies yet.</Empty> : (
        <div className="grid-2">
          <Card>
            <table className="table">
              <thead><tr><th>Policy</th><th>Product</th><th>Cover</th><th>Status</th></tr></thead>
              <tbody>
                {data.items.map((p) => (
                  <tr key={p.id} className="clickable" onClick={() => open(p.id)}>
                    <td>{p.policyNumber}</td><td>{p.productCode}</td><td>{inr(p.sumInsured)}</td><td><Badge value={p.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
          {selected && (
            <Card title={selected.policyNumber}>
              <table className="kv">
                <tbody>
                  <tr><td>Status</td><td><Badge value={selected.status} /></td></tr>
                  <tr><td>Sum insured</td><td>{inr(selected.sumInsured)}</td></tr>
                  <tr><td>Premium</td><td>{inr(selected.premium)}</td></tr>
                  <tr><td>Period</td><td>{day(selected.startDate)} → {day(selected.endDate)}</td></tr>
                </tbody>
              </table>
              <h4>Coverage</h4>
              <ul className="bullets">{(selected.coverage || []).map((c) => <li key={c}>{c}</li>)}</ul>
              <h4>Documents</h4>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
                {docs.schedule
                  ? <button className="btn sm" onClick={() => getPdf(docs.schedule)}>Download policy schedule (v{docs.schedule.version})</button>
                  : <span className="muted small">{selected.status === 'PENDING_PAYMENT' ? 'Your policy schedule is issued once the premium is paid.' : 'Your policy schedule is being generated…'}</span>}
                {docs.wording && <button className="btn sm ghost" onClick={() => getPdf(docs.wording)}>Policy wording</button>}
              </div>
              <h4>History</h4>
              <ul className="timeline">{selected.history.map((h, i) => <li key={i}><strong>{h.to_status}</strong> <span className="muted small">{new Date(h.created_at).toLocaleString('en-IN')} · {h.reason}</span></li>)}</ul>
              {['ACTIVE', 'PENDING_PAYMENT'].includes(selected.status) && <button className="btn ghost danger" onClick={() => cancel(selected.id)}>Cancel policy</button>}
            </Card>
          )}
        </div>
      )}
    </>
  );
}
