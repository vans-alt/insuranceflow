import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext.jsx';
import { ErrorNote, Field } from '../components/ui.jsx';

export default function Register() {
  const { register } = useAuth();
  const navigate = useNavigate();
  const [form, setForm] = useState({ fullName: '', email: '', password: '' });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await register(form.fullName, form.email, form.password);
      navigate('/app/profile');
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
        <p>Create your account, complete KYC once, and manage every policy in one place.</p>
      </div>
      <form className="auth-card" onSubmit={submit}>
        <h2>Create account</h2>
        <Field label="Full name"><input required minLength={2} value={form.fullName} onChange={set('fullName')} /></Field>
        <Field label="Email"><input type="email" required value={form.email} onChange={set('email')} /></Field>
        <Field label="Password" hint="8+ characters with an uppercase letter and a digit">
          <input type="password" required minLength={8} value={form.password} onChange={set('password')} />
        </Field>
        <ErrorNote error={error} />
        <button className="btn full" disabled={busy}>{busy ? 'Creating…' : 'Create account'}</button>
        <p className="muted small">Already registered? <Link to="/login">Sign in</Link></p>
      </form>
    </div>
  );
}
