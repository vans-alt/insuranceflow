import { Link } from 'react-router-dom';
import { inr } from '../../api/client.js';
import { useApi } from '../../hooks/useApi.js';
import { Badge, Card, Empty, PageHeader, Stat } from '../../components/ui.jsx';

export default function AdminDashboard() {
  const review = useApi('/claims?status=UNDER_REVIEW');
  const submitted = useApi('/claims?status=SUBMITTED');
  const policies = useApi('/policies?limit=100');
  const kyc = useApi('/customers?kycStatus=PENDING');
  const health = useApi('/health');

  const active = policies.data?.items.filter((p) => p.status === 'ACTIVE') || [];
  const queue = [...(review.data || [])].sort((a, b) => (b.fraudScore ?? 0) - (a.fraudScore ?? 0));

  return (
    <>
      <PageHeader title="Operations" subtitle="Claims queue, KYC backlog and platform health" />
      <div className="stats">
        <Stat label="Claims to review" value={review.data?.length ?? '…'} hint={`${submitted.data?.length ?? 0} awaiting fraud scoring`} />
        <Stat label="KYC pending" value={kyc.data?.total ?? '…'} />
        <Stat label="Active policies" value={active.length} />
        <Stat label="Premium in force" value={inr(active.reduce((a, p) => a + p.premium, 0))} />
      </div>
      <div className="grid-2">
        <Card title="Highest-risk claims">
          {!queue.length ? <Empty>Queue is clear.</Empty> : (
            <ul className="list">
              {queue.slice(0, 6).map((c) => (
                <li key={c.id}>
                  <span><Link to={`/admin/claims?open=${c.id}`}><strong>{c.claimNumber}</strong></Link><br /><span className="muted small">{c.claimType} · {inr(c.amount)}</span></span>
                  <span className="score">{c.fraudScore ?? '—'}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="Service health">
          {!health.data ? <Empty>Checking…</Empty> : (
            <ul className="list">
              {health.data.services.map((s) => <li key={s.route}><span className="mono small">{s.route}</span><Badge value={s.status === 'up' ? 'ACTIVE' : 'FAILED'} /></li>)}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
