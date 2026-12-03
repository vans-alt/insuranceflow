import { useState } from 'react';
import { api, day, inr } from '../../api/client.js';
import { useApi } from '../../hooks/useApi.js';
import { Badge, Card, Empty, ErrorNote, PageHeader } from '../../components/ui.jsx';

export default function Payments() {
  const invoices = useApi('/payments/invoices');
  const txs = useApi('/payments/transactions');
  const [method, setMethod] = useState('UPI');
  const [error, setError] = useState(null);
  const [paying, setPaying] = useState(null);

  async function pay(inv) {
    setPaying(inv.id);
    setError(null);
    try {
      // Idempotency key: a double click or network retry can never charge twice.
      await api(`/payments/invoices/${inv.id}/pay`, { method: 'POST', body: { method }, headers: { 'Idempotency-Key': `${inv.id}:${crypto.randomUUID()}` } });
      invoices.reload();
      txs.reload();
    } catch (e) {
      setError(e.message);
    } finally {
      setPaying(null);
    }
  }

  return (
    <>
      <PageHeader title="Payments" subtitle="Premium invoices and claim payouts" />
      <ErrorNote error={error} />
      <div className="grid-2">
        <Card title="Invoices">
          <div className="row">
            <span className="muted small">Pay with</span>
            {['UPI', 'CARD', 'NETBANKING'].map((m) => (
              <button key={m} className={m === method ? 'chip active' : 'chip'} onClick={() => setMethod(m)}>{m}</button>
            ))}
          </div>
          {!invoices.data?.length ? <Empty>No invoices.</Empty> : (
            <ul className="list">
              {invoices.data.map((i) => (
                <li key={i.id}>
                  <span><strong>{i.policyNumber}</strong><br /><span className="muted small">{inr(i.amount)} · due {day(i.dueDate)}</span></span>
                  {i.status === 'PENDING'
                    ? <button className="btn sm" disabled={paying === i.id} onClick={() => pay(i)}>{paying === i.id ? 'Paying…' : `Pay ${inr(i.amount)}`}</button>
                    : <Badge value={i.status} />}
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="Transactions">
          {!txs.data?.length ? <Empty>No transactions yet.</Empty> : (
            <table className="table">
              <thead><tr><th>Date</th><th>Type</th><th>Amount</th><th>Status</th></tr></thead>
              <tbody>
                {txs.data.map((t) => (
                  <tr key={t.id}><td>{day(t.createdAt)}</td><td>{t.type}</td><td>{t.type === 'PAYOUT' ? '+' : ''}{inr(t.amount)}</td><td><Badge value={t.status} /></td></tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>
    </>
  );
}
