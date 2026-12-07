import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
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
  const [kycNeeded, setKycNeeded] = useState(false);
  const [referred, setReferred] = useState(null);
  const [explain, setExplain] = useState(null); // { loading } | result | { error }
  const [compare, setCompare] = useState(null);
  const me = useApi('/customers/me');
  const set = (k, cast = (v) => v) => (e) => setForm({ ...form, [k]: cast(e.target.type === 'checkbox' ? e.target.checked : e.target.value) });

  if (products.loading) return <Loading />;
  const product = products.data.find((p) => p.code === code);

  async function getQuote(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setQuote(null);
    setExplain(null);
    setCompare(null);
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

  function quoteBody(sumInsured) {
    const body = { productCode: code, sumInsured, termMonths: Number(form.termMonths) };
    if (code !== 'MOTOR') body.applicant = { age: Number(form.age), smoker: form.smoker, preExistingConditions: form.conditions ? form.conditions.split(',').map((s) => s.trim()) : [] };
    if (code === 'MOTOR') body.vehicle = { year: Number(form.vehicleYear), registrationNumber: form.registration.toUpperCase(), noClaimBonusPercent: Number(form.ncb) };
    if (code === 'TRAVEL') body.destination = form.destination;
    return body;
  }

  async function explainQuote() {
    setExplain({ loading: true });
    try {
      setExplain(await api(`/agent/quotes/${quote.id}/explain`, { method: 'POST' }));
    } catch (err) {
      setExplain({ error: err.message });
    }
  }

  // Same details, three cover amounts — priced by the real rating engine (no AI involved).
  async function compareCover() {
    const base = Number(form.sumInsured);
    const options = [...new Set([base / 2, base, base * 2].map((v) => Math.round(Math.min(product.maxSumInsured, Math.max(product.minSumInsured, v)) / 1000) * 1000))];
    setCompare({ loading: true });
    try {
      const rows = await Promise.all(options.map((si) => api('/quotes', { method: 'POST', body: quoteBody(si) })));
      setCompare({ rows });
    } catch (err) {
      setCompare({ error: err.message });
    }
  }

  async function choose(q) {
    setQuote(q);
    setExplain(null);
    setForm({ ...form, sumInsured: q.sumInsured });
  }

  async function buy() {
    setBusy(true);
    try {
      const policy = await api('/policies', { method: 'POST', body: { quoteId: quote.id } });
      if (policy.status === 'PENDING_UNDERWRITING') { setReferred(policy); setBusy(false); return; }
      navigate('/app/payments');
    } catch (err) {
      if (err.code === 'KYC_REQUIRED') setKycNeeded(true);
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
            {(kycNeeded || (me.data && me.data.kyc?.status !== 'VERIFIED')) && !referred && (
              <p className="hint-warn small">Buying a policy needs verified KYC (status: {me.data?.kyc?.status?.replace(/_/g, ' ').toLowerCase() || 'not submitted'}). <Link to="/app/profile">Complete KYC in Profile</Link>.</p>
            )}
            {referred && (
              <div className="precheck warn"><strong>Application {referred.policyNumber} is with an underwriter.</strong>
                <p className="small" style={{ margin: '4px 0 0' }}>Most applications are approved instantly; yours needs a quick human review (usually within one working day). We'll notify you, and you can pay from Payments once it's approved.</p>
                <Link to="/app/policies">View my applications</Link></div>
            )}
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
              <div className="row" style={{ marginBottom: 10 }}>
                <button className="btn sm ghost" onClick={explainQuote} disabled={explain?.loading}>{explain?.loading ? 'Reading the policy wording…' : '✦ Explain this quote'}</button>
                <button className="btn sm ghost" onClick={compareCover} disabled={compare?.loading}>{compare?.loading ? 'Pricing…' : 'Compare cover amounts'}</button>
              </div>
              {compare?.rows && (
                <table className="table compact compare">
                  <thead><tr><th>Cover</th><th>Premium (incl. GST)</th><th>Per month</th><th /></tr></thead>
                  <tbody>{compare.rows.map((q) => (
                    <tr key={q.id} className={q.sumInsured === quote.sumInsured ? 'selected' : ''}>
                      <td>{inr(q.sumInsured)}</td><td>{inr(q.premium.totalPremium)}</td><td className="muted">{inr(Math.round(q.premium.totalPremium / (q.termMonths || 12)))}</td>
                      <td>{q.sumInsured !== quote.sumInsured && <button className="link" onClick={() => choose(q)}>Choose</button>}</td>
                    </tr>))}
                  </tbody>
                </table>
              )}
              {compare?.error && <ErrorNote error={compare.error} />}
              {explain && !explain.loading && (explain.error ? <ErrorNote error={explain.error} /> : (
                <div className="ai-panel explain">
                  <p style={{ marginTop: 0 }}><strong>In plain words:</strong> {explain.summary}</p>
                  {explain.covered?.length > 0 && <><h4>Covered</h4><ul className="bullets small">{explain.covered.map((x) => <li key={x}>{x}</li>)}</ul></>}
                  {explain.not_covered?.length > 0 && <><h4>Not covered</h4><ul className="bullets small">{explain.not_covered.map((x) => <li key={x}>{x}</li>)}</ul></>}
                  {explain.waiting_periods?.length > 0 && <><h4>Waiting periods</h4><ul className="bullets small">{explain.waiting_periods.map((x) => <li key={x}>{x}</li>)}</ul></>}
                  <h4>Why this premium</h4><p className="small">{explain.premium_explained}</p>
                  {explain.tips?.length > 0 && <><h4>Tips</h4><ul className="bullets small">{explain.tips.map((x) => <li key={x}>{x}</li>)}</ul></>}
                  <p className="muted small" style={{ marginBottom: 0 }}>From the policy wording: {explain.sources.map((s) => s.heading).join(' · ') || '—'} · {explain.explainedBy === 'rules-only' ? 'summarised without AI' : 'explained by AI'}. The policy wording is the final word.</p>
                </div>
              ))}
              <button className="btn full" onClick={buy} disabled={busy}>Buy this policy</button>
            </div>
          )}
        </Card>
      </div>
    </>
  );
}
