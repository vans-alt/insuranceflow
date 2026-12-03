import { useState } from 'react';
import { DOC_TYPE_LABEL, day, download } from '../../api/client.js';
import { useApi } from '../../hooks/useApi.js';
import { Card, Empty, ErrorNote, Loading, PageHeader } from '../../components/ui.jsx';

const FILTERS = [['', 'All'], ['POLICY_SCHEDULE', 'Policy schedules'], ['CLAIM_DECISION_LETTER', 'Claim letters'], ['POLICY_WORDING', 'Policy wordings'], ['UPLOADED_DOCUMENT', 'Policy documents']];

/** Client: own policy schedules + claim letters, and the public product wordings (all PDFs in Azure Blob Storage). */
export default function Documents() {
  const [type, setType] = useState('');
  const { data, loading, error } = useApi(`/documents?limit=100${type ? `&docType=${type}` : ''}`, [type]);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(null);

  async function get(d) {
    setErr(null);
    setBusy(d.id);
    try {
      await download(d.downloadPath.replace(/^\/api/, ''), `${d.title}.pdf`);
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <PageHeader title="Documents" subtitle="Your policy schedules, claim letters and product policy wordings. Ask Ira about anything in them." />
      <div className="chips" style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap' }}>
        {FILTERS.map(([v, label]) => (
          <button key={v} className={`chip ${type === v ? 'active' : ''}`} onClick={() => setType(v)}>{label}</button>
        ))}
      </div>
      <ErrorNote error={error || err} />
      {loading ? <Loading /> : !data?.items.length ? (
        <Empty>No documents yet. Your policy schedule appears here once your first policy is active.</Empty>
      ) : (
        <Card>
          <table className="table">
            <thead><tr><th>Document</th><th>Type</th><th>Reference</th><th>Version</th><th>Updated</th><th /></tr></thead>
            <tbody>
              {data.items.map((d) => (
                <tr key={d.id}>
                  <td>{d.title}</td>
                  <td>{DOC_TYPE_LABEL[d.docType] || d.docType}</td>
                  <td className="muted small">{d.claimNumber || d.policyNumber || d.productCode}</td>
                  <td>v{d.version}</td>
                  <td>{day(d.updatedAt)}</td>
                  <td><button className="btn sm ghost" disabled={busy === d.id} onClick={() => get(d)}>{busy === d.id ? 'Downloading…' : 'Download PDF'}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </>
  );
}
