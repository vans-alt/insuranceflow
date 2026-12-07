import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';

// Public page (no login): hospitals, banks and garages check that a policy document is genuine and in force.
export default function Verify() {
  const [params] = useSearchParams();
  const [form, setForm] = useState({ policyNumber: params.get('policy') || '', code: params.get('code') || '' });
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);

  async function check(e) {
    e.preventDefault();
    setBusy(true);
    setResult(null);
    try {
      const qs = new URLSearchParams({ policyNumber: form.policyNumber.trim(), code: form.code.trim() });
      const r = await fetch(`/api/documents/verify?${qs}`);
      const data = await r.json();
      setResult(r.ok ? data : { valid: false, message: data?.error?.message || 'Could not check right now' });
    } catch {
      setResult({ valid: false, message: 'Could not reach InsureFlow — please try again' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="verify-page">
      <header className="mainnav"><div className="wrap row-between"><Link to="/" className="brand">Insure<span>Flow</span></Link><Link className="navlink" to="/login">Login</Link></div></header>
      <main className="wrap verify-wrap">
        <h1>Verify a policy</h1>
        <p className="muted">Enter the policy number and the verification code printed on the policy schedule. You'll see whether it's a genuine InsureFlow policy and its live status.</p>
        <form className="card form verify-form" onSubmit={check}>
          <label className="field"><span>Policy number</span><input required placeholder="POL-HEALTH-2026-123456" value={form.policyNumber} onChange={(e) => setForm({ ...form, policyNumber: e.target.value.toUpperCase() })} /></label>
          <label className="field"><span>Verification code</span><input required placeholder="ABCDE-FGHJK" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} /></label>
          <button className="btn" disabled={busy}>{busy ? 'Checking…' : 'Verify'}</button>
        </form>
        {result && (
          <div className={`verify-result ${result.valid ? (result.inForce ? 'ok' : 'warn') : 'bad'}`}>
            <div className="verify-icon">{result.valid ? (result.inForce ? '✓' : '!') : '✗'}</div>
            <div>
              <strong>{result.message}</strong>
              {result.valid && (
                <table className="kv"><tbody>
                  <tr><td>Policy</td><td>{result.policyNumber} · {result.productCode}</td></tr>
                  <tr><td>Policyholder</td><td>{result.policyholder || '—'}</td></tr>
                  <tr><td>Status</td><td>{result.status?.replace(/_/g, ' ')}</td></tr>
                  <tr><td>Cover period</td><td>{result.startDate ? `${String(result.startDate).slice(0, 10)} to ${String(result.endDate).slice(0, 10)}` : '—'}</td></tr>
                  {result.schedule && <tr><td>Latest schedule</td><td>version {result.schedule.version}, issued {new Date(result.schedule.issuedAt).toLocaleDateString('en-IN')}</td></tr>}
                </tbody></table>
              )}
              <p className="muted small" style={{ marginBottom: 0 }}>Checked {new Date(result.checkedAt || Date.now()).toLocaleString('en-IN')}. For cover amounts or cashless approval, contact InsureFlow.</p>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
