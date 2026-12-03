import { useState } from 'react';
import { api, day } from '../../api/client.js';
import { useApi } from '../../hooks/useApi.js';
import { Badge, Card, Empty, ErrorNote, PageHeader } from '../../components/ui.jsx';

export default function Customers() {
  const [q, setQ] = useState('');
  const [kycStatus, setKycStatus] = useState('');
  const qs = new URLSearchParams({ ...(q && { q }), ...(kycStatus && { kycStatus }) }).toString();
  const { data, reload } = useApi(`/customers?${qs}`, [qs]);
  const [error, setError] = useState(null);

  async function review(id, status) {
    setError(null);
    try {
      await api(`/customers/${id}/kyc`, { method: 'PATCH', body: { status, note: status === 'REJECTED' ? 'Document unreadable — please resubmit' : undefined } });
      reload();
    } catch (e) {
      setError(e.message);
    }
  }

  return (
    <>
      <PageHeader title="Customers & KYC" />
      <div className="row toolbar">
        <input placeholder="Search name or email" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={kycStatus} onChange={(e) => setKycStatus(e.target.value)}>
          <option value="">All KYC</option>
          {['PENDING', 'VERIFIED', 'REJECTED', 'NOT_SUBMITTED'].map((s) => <option key={s}>{s}</option>)}
        </select>
      </div>
      <ErrorNote error={error} />
      <Card>
        {!data?.items.length ? <Empty>No customers found.</Empty> : (
          <table className="table">
            <thead><tr><th>Name</th><th>Email</th><th>City</th><th>Joined</th><th>KYC</th><th /></tr></thead>
            <tbody>
              {data.items.map((c) => (
                <tr key={c.id}>
                  <td>{c.fullName}</td><td>{c.email}</td><td>{c.address?.city || '—'}</td><td>{day(c.createdAt)}</td>
                  <td><Badge value={c.kyc?.status || 'NOT_SUBMITTED'} /> {c.kyc?.documentType && <span className="muted small">{c.kyc.documentType} {c.kyc.documentNumberMasked}</span>}</td>
                  <td>
                    {c.kyc?.status === 'PENDING' && (
                      <span className="row">
                        <button className="btn sm" onClick={() => review(c.id, 'VERIFIED')}>Verify</button>
                        <button className="btn sm ghost danger" onClick={() => review(c.id, 'REJECTED')}>Reject</button>
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
