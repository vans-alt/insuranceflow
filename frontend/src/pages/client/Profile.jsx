import { useEffect, useState } from 'react';
import { api, upload } from '../../api/client.js';
import { useApi } from '../../hooks/useApi.js';
import { Badge, Card, ErrorNote, Field, Loading, PageHeader } from '../../components/ui.jsx';

const DOC_LABEL = { PAN: 'PAN card', AADHAAR: 'Aadhaar', PASSPORT: 'Passport', DRIVING_LICENSE: 'Driving licence' };
const NUMBER_HINT = { PAN: 'e.g. ABCPE1234F', AADHAAR: '12 digits', PASSPORT: 'e.g. K1234567', DRIVING_LICENSE: 'e.g. MH1220150012345' };

export default function Profile() {
  const { data, loading, reload } = useApi('/customers/me');
  const [form, setForm] = useState(null);
  const [kyc, setKyc] = useState({ documentType: 'PAN', documentNumber: '' });
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const pending = data?.kyc?.status === 'PENDING';

  // While the AI verifies the document, refresh every few seconds so the result appears by itself.
  useEffect(() => {
    if (!pending) return undefined;
    const t = setInterval(reload, 4000);
    return () => clearInterval(t);
  }, [pending, reload]);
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
    if (!file) { setError('Please attach a PDF or photo of the document'); return; }
    if (!['application/pdf', 'image/jpeg', 'image/png'].includes(file.type)) { setError('Only PDF, JPG or PNG files'); return; }
    if (file.size > 10 * 1024 * 1024) { setError('The file is larger than 10 MB'); return; }
    setBusy(true);
    try {
      const doc = await upload(`/documents/kyc?documentType=${kyc.documentType}&filename=${encodeURIComponent(file.name)}`, file);
      await api('/customers/me/kyc', { method: 'POST', body: { ...kyc, documentId: doc.id } });
      setMsg('KYC submitted — we are checking your document now');
      setFile(null);
      reload();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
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
        <Card title="KYC verification">
          <div className="row-between"><span>Status</span><Badge value={data.kyc?.status || 'NOT_SUBMITTED'} /></div>
          {data.kyc?.documentNumberMasked && <p className="muted small">{DOC_LABEL[data.kyc.documentType]} {data.kyc.documentNumberMasked}</p>}
          {pending && <div className="precheck warn"><strong>Checking your document…</strong><p className="small" style={{ margin: '4px 0 0' }}>This usually takes under a minute. Some documents are checked by our KYC team (within one working day).</p></div>}
          {data.kyc?.status === 'VERIFIED' && <div className="precheck ok"><strong>Your KYC is verified.</strong> You can buy policies and claims can be paid out.</div>}
          {data.kyc?.status === 'REJECTED' && <div className="precheck bad"><strong>We couldn't verify your KYC.</strong><p className="small" style={{ margin: '4px 0 0' }}>{data.kyc.message || data.kyc.note || 'Please upload a clear copy of your original document.'}</p></div>}
          {['NOT_SUBMITTED', 'REJECTED'].includes(data.kyc?.status || 'NOT_SUBMITTED') && (
            <form className="form" onSubmit={submitKyc}>
              {(!data.dob || !data.fullName) && <p className="hint-warn small">Save your full name and date of birth first — they must match the document.</p>}
              <Field label="Document">
                <select value={kyc.documentType} onChange={(e) => setKyc({ ...kyc, documentType: e.target.value })}>{Object.entries(DOC_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
              </Field>
              <Field label="Document number" hint={NUMBER_HINT[kyc.documentType]}><input required value={kyc.documentNumber} onChange={(e) => setKyc({ ...kyc, documentNumber: e.target.value.toUpperCase() })} /></Field>
              <label className="dropzone">
                <input type="file" accept="application/pdf,image/jpeg,image/png" onChange={(e) => setFile(e.target.files[0] || null)} />
                <strong>{file ? file.name : 'Upload the document'}</strong><span className="muted small">{file ? `${Math.ceil(file.size / 1024)} KB` : 'PDF works best (checked instantly). JPG/PNG are checked by our team.'}</span>
              </label>
              <p className="muted small">We check that the document is genuine and matches your profile, and look at your insurance history. Only a masked copy of the number is stored.</p>
              <button className="btn" disabled={busy}>{busy ? 'Submitting…' : 'Submit for verification'}</button>
            </form>
          )}
        </Card>
      </div>
    </>
  );
}
