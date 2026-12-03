import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext.jsx';
import { ErrorNote, Field } from '../components/ui.jsx';

export default function Login() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [form, setForm] = useState({ email: '', password: '' });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const user = await login(form.email, form.password);
      const home = user.role === 'ADMIN' ? '/admin' : '/app';
      const next = params.get('next') || '';
      navigate(next.startsWith(home) ? next : home); // only same-portal, same-origin paths
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <div className="auth-hero">
        <Link to="/" className="brand big">Insure<span>Flow</span></Link>
        <p>Health, motor, life and travel cover — quoted in seconds, claimed without the paperwork chase.</p>
      </div>
      <form className="auth-card" onSubmit={submit}>
        <h2>Sign in</h2>
        <Field label="Email"><input type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
        <Field label="Password"><input type="password" required value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
        <ErrorNote error={error} />
        <button className="btn full" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        <p className="muted small">New here? <Link to="/register">Create an account</Link></p>
        <p className="muted small">Admin demo: admin@insureflow.io / Admin@12345</p>
      </form>
    </div>
  );
}
