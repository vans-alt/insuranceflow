import { useEffect, useState } from 'react';
import { api } from '../../api/client.js';
import { useApi } from '../../hooks/useApi.js';
import { Badge, Card, ErrorNote, Field, Loading, PageHeader } from '../../components/ui.jsx';

export default function Profile() {
  const { data, loading, reload } = useApi('/customers/me');
  const [form, setForm] = useState(null);
  const [kyc, setKyc] = useState({ documentType: 'PAN', documentNumber: '' });
  const [msg, setMsg] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (data) setForm({ fullName: data.fullName || '', phone: data.phone || '', dob: data.dob || '', gender: data.gender || 'FEMALE', address: data.address || { line1: '', city: '', state: '', postalCode: '', country: 'IN' } });
  }, [data]);

  if (loading || !form) return <Loading />;
  const setAddr = (k) => (e) => setForm({ ...form, address: { ...form.address, [k]: e.target.value } });

  async function save(e) {
    e.preventDefault();
    setError(null);
    try {
      // send only filled-in fields; the service validates each one it receives
      const body = Object.fromEntries(Object.entries(form).filter(([k, v]) => (k === 'address' ? v.line1 : v !== '')));
      await api('/customers/me', { method: 'PUT', body });
      setMsg('Profile saved');
      reload();
    } catch (err) {
      setError(err.message);
    }
  }
  async function submitKyc(e) {
    e.preventDefault();
    setError(null);
    try {
      await api('/customers/me/kyc', { method: 'POST', body: kyc });
      setMsg('KYC submitted for verification');
      reload();
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <>
      <PageHeader title="Profile & KYC" />
      {msg && <div className="success">{msg}</div>}
      <ErrorNote error={error} />
      <div className="grid-2">
        <Card title="Personal details">
          <form className="form" onSubmit={save}>
            <Field label="Full name"><input value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} /></Field>
            <Field label="Mobile"><input placeholder="+919876543210" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></Field>
            <Field label="Date of birth"><input type="date" value={form.dob} onChange={(e) => setForm({ ...form, dob: e.target.value })} /></Field>
            <Field label="Gender">
              <select value={form.gender} onChange={(e) => setForm({ ...form, gender: e.target.value })}>{['FEMALE', 'MALE', 'OTHER'].map((g) => <option key={g}>{g}</option>)}</select>
            </Field>
            <Field label="Address"><input value={form.address.line1} onChange={setAddr('line1')} /></Field>
            <div className="row">
              <Field label="City"><input value={form.address.city} onChange={setAddr('city')} /></Field>
              <Field label="State"><input value={form.address.state} onChange={setAddr('state')} /></Field>
              <Field label="PIN"><input value={form.address.postalCode} onChange={setAddr('postalCode')} /></Field>
            </div>
            <button className="btn">Save</button>
          </form>
        </Card>
        <Card title="KYC">
          <p>Status: <Badge value={data.kyc?.status || 'NOT_SUBMITTED'} /></p>
          {data.kyc?.documentNumberMasked && <p className="muted small">{data.kyc.documentType} {data.kyc.documentNumberMasked}</p>}
          {['NOT_SUBMITTED', 'REJECTED'].includes(data.kyc?.status || 'NOT_SUBMITTED') && (
            <form className="form" onSubmit={submitKyc}>
              <Field label="Document">
                <select value={kyc.documentType} onChange={(e) => setKyc({ ...kyc, documentType: e.target.value })}>{['PAN', 'AADHAAR', 'PASSPORT', 'DRIVING_LICENSE'].map((d) => <option key={d}>{d}</option>)}</select>
              </Field>
              <Field label="Document number" hint="We store only a masked copy"><input required value={kyc.documentNumber} onChange={(e) => setKyc({ ...kyc, documentNumber: e.target.value })} /></Field>
              <button className="btn">Submit KYC</button>
            </form>
          )}
        </Card>
      </div>
    </>
  );
}
