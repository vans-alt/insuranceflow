import { Link } from 'react-router-dom';
import { useApi } from '../../hooks/useApi.js';
import { day, inr } from '../../api/client.js';
import { useAuth } from '../../auth/AuthContext.jsx';
import { Badge, Card, Empty, PageHeader, Stat } from '../../components/ui.jsx';

export default function ClientDashboard() {
  const { user } = useAuth();
  const policies = useApi('/policies');
  const claims = useApi('/claims');
  const invoices = useApi('/payments/invoices');
  const notes = useApi('/notifications');

  const active = policies.data?.items.filter((p) => p.status === 'ACTIVE') || [];
  const due = invoices.data?.filter((i) => i.status === 'PENDING') || [];
  const openClaims = claims.data?.filter((c) => !['PAID', 'REJECTED'].includes(c.status)) || [];

  return (
    <>
      <PageHeader title={`Hello, ${user.fullName.split(' ')[0]}`} subtitle="Your cover at a glance" action={<Link className="btn" to="/app/quote">Get a quote</Link>} />
      <div className="stats">
        <Stat label="Active policies" value={active.length} />
        <Stat label="Total cover" value={inr(active.reduce((a, p) => a + p.sumInsured, 0))} />
        <Stat label="Open claims" value={openClaims.length} />
        <Stat label="Payments due" value={inr(due.reduce((a, i) => a + i.amount, 0))} hint={due.length ? <Link to="/app/payments">Pay now →</Link> : 'All clear'} />
      </div>
      <div className="grid-2">
        <Card title="Policies">
          {!policies.data?.items.length ? <Empty>No policies yet. <Link to="/app/quote">Get a quote</Link></Empty> : (
            <ul className="list">
              {policies.data.items.slice(0, 5).map((p) => (
                <li key={p.id}><span><strong>{p.policyNumber}</strong><br /><span className="muted small">{p.productCode} · {inr(p.sumInsured)} · till {day(p.endDate)}</span></span><Badge value={p.status} /></li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="Notifications">
          {!notes.data?.items.length ? <Empty>Nothing new.</Empty> : (
            <ul className="list">
              {notes.data.items.slice(0, 6).map((n) => (
                <li key={n.id} className={n.read ? '' : 'unread'}><span><strong>{n.subject}</strong><br /><span className="muted small">{n.body}</span></span></li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
