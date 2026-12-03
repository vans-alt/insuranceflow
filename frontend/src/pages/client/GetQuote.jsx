import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, inr } from '../../api/client.js';
import { useApi } from '../../hooks/useApi.js';
import { Card, ErrorNote, Field, Loading, PageHeader } from '../../components/ui.jsx';

export default function GetQuote() {
  const navigate = useNavigate();
  const products = useApi('/products');
  const [code, setCode] = useState('HEALTH');
  const [form, setForm] = useState({ sumInsured: 500000, termMonths: 12, age: 30, smoker: false, conditions: '', vehicleYear: 2022, registration: '', ncb: 0, destination: 'EUROPE' });
  const [quote, setQuote] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (k, cast = (v) => v) => (e) => setForm({ ...form, [k]: cast(e.target.type === 'checkbox' ? e.target.checked : e.target.value) });

  if (products.loading) return <Loading />;
  const product = products.data.find((p) => p.code === code);

  async function getQuote(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setQuote(null);
    const body = { productCode: code, sumInsured: Number(form.sumInsured), termMonths: Number(form.termMonths) };
    if (code !== 'MOTOR') body.applicant = { age: Number(form.age), smoker: form.smoker, preExistingConditions: form.conditions ? form.conditions.split(',').map((s) => s.trim()) : [] };
    if (code === 'MOTOR') body.vehicle = { year: Number(form.vehicleYear), registrationNumber: form.registration.toUpperCase(), noClaimBonusPercent: Number(form.ncb) };
    if (code === 'TRAVEL') body.destination = form.destination;
    try {
      setQuote(await api('/quotes', { method: 'POST', body }));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function buy() {
    setBusy(true);
    try {
      await api('/policies', { method: 'POST', body: { quoteId: quote.id } });
      navigate('/app/payments');
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="Get a quote" subtitle="Instant premium — no phone calls" />
      <div className="tabs">
        {products.data.map((p) => (
          <button key={p.code} className={p.code === code ? 'tab active' : 'tab'} onClick={() => { setCode(p.code); setQuote(null); setForm({ ...form, termMonths: p.terms[0], sumInsured: p.minSumInsured }); }}>
            {p.name}
          </button>
        ))}
      </div>
      <div className="grid-2">
        <Card>
          <p className="muted">{product.description}</p>
          <form onSubmit={getQuote} className="form">
            <Field label="Sum insured (₹)" hint={`${inr(product.minSumInsured)} – ${inr(product.maxSumInsured)}`}>
              <input type="number" value={form.sumInsured} onChange={set('sumInsured')} />
            </Field>
            <Field label="Term">
              <select value={form.termMonths} onChange={set('termMonths')}>
                {product.terms.map((t) => <option key={t} value={t}>{t >= 12 ? `${t / 12} year${t > 12 ? 's' : ''}` : `${t} month${t > 1 ? 's' : ''}`}</option>)}
              </select>
            </Field>
            {code !== 'MOTOR' && (
              <>
                <Field label="Age"><input type="number" value={form.age} onChange={set('age')} /></Field>
                {code !== 'TRAVEL' && <label className="check"><input type="checkbox" checked={form.smoker} onChange={set('smoker')} /> Smoker / tobacco user</label>}
                {code === 'HEALTH' && <Field label="Pre-existing conditions" hint="comma separated, e.g. diabetes, hypertension"><input value={form.conditions} onChange={set('conditions')} /></Field>}
              </>
            )}
            {code === 'MOTOR' && (
              <>
                <Field label="Registration number"><input placeholder="KA01AB1234" value={form.registration} onChange={set('registration')} /></Field>
                <Field label="Manufacturing year"><input type="number" value={form.vehicleYear} onChange={set('vehicleYear')} /></Field>
                <Field label="No claim bonus">
                  <select value={form.ncb} onChange={set('ncb')}>{[0, 20, 25, 35, 45, 50].map((n) => <option key={n} value={n}>{n}%</option>)}</select>
                </Field>
              </>
            )}
            {code === 'TRAVEL' && (
              <Field label="Destination">
                <select value={form.destination} onChange={set('destination')}>
                  {['DOMESTIC', 'ASIA', 'EUROPE', 'USA_CANADA', 'WORLDWIDE'].map((d) => <option key={d}>{d}</option>)}
                </select>
              </Field>
            )}
            <ErrorNote error={error} />
            <button className="btn" disabled={busy}>{busy ? 'Calculating…' : 'Calculate premium'}</button>
          </form>
        </Card>
        <Card title={quote ? 'Your quote' : "What's covered"}>
          {!quote ? (
            <ul className="bullets">{product.coverage.map((c) => <li key={c}>{c}</li>)}</ul>
          ) : (
            <div className="quote">
              <div className="quote-total">{inr(quote.premium.totalPremium)}<span className="muted small"> total incl. GST</span></div>
              <table className="kv">
                <tbody>
                  <tr><td>Net premium</td><td>{inr(quote.premium.netPremium)}</td></tr>
                  <tr><td>GST ({quote.premium.taxRate * 100}%)</td><td>{inr(quote.premium.tax)}</td></tr>
                  {quote.premium.factors.map((f) => <tr key={f.name}><td className="muted">{f.name.replace(/_/g, ' ')}</td><td>× {f.multiplier}</td></tr>)}
                </tbody>
              </table>
              <p className="muted small">Valid until {new Date(quote.expiresAt).toLocaleDateString('en-IN')}</p>
              <button className="btn full" onClick={buy} disabled={busy}>Buy this policy</button>
            </div>
          )}
        </Card>
      </div>
    </>
  );
}
