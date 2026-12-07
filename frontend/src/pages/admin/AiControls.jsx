import { useState } from 'react';
import { api } from '../../api/client.js';
import { useApi } from '../../hooks/useApi.js';
import { Badge, Card, Empty, ErrorNote, PageHeader } from '../../components/ui.jsx';

const ICON = { PASS: '✓', WARN: '!', FAIL: '✗', SKIP: '–' };
const FILTERS = [['', 'Everything'], ['BLOCKED', 'Blocked prompts'], ['DENIED', 'Denied record access'], ['OK', 'Allowed']];

export default function AiControls() {
  const [report, setReport] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [filter, setFilter] = useState('');
  const audit = useApi(`/agent/audit?limit=200${filter ? `&outcome=${filter}` : ''}`, [filter]);

  async function validate(live) {
    setError(null);
    setBusy(true);
    try {
      setReport(await api(`/agent/llm/validate?live=${live}`));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="AI controls" subtitle="Validate the AI model connection and see what the AI accessed or was blocked from" />
      <div className="grid-2">
        <Card title="AI model (LLM) validation">
          <p className="muted small">Checks the endpoint URL, API key, deployment name and limits. The live test also sends three tiny requests: a reply, a strict-JSON reply (needed for claim and KYC assessments) and the tool mode.</p>
          <div className="row">
            <button className="btn sm ghost" disabled={busy} onClick={() => validate(false)}>Check configuration</button>
            <button className="btn sm" disabled={busy} onClick={() => validate(true)}>{busy ? 'Testing…' : 'Run live test'}</button>
          </div>
          <ErrorNote error={error} />
          {report && (
            <>
              <div className="row-between" style={{ marginTop: 12 }}>
                <span><Badge value={report.status} /> <span className="small">{report.provider} · {report.model || 'no model set'}</span></span>
                {report.latencyMs != null && <span className="muted small">{report.latencyMs} ms</span>}
              </div>
              <table className="factors"><tbody>
                {report.checks.map((c) => (
                  <tr key={c.code} className={c.status === 'PASS' ? 'supports' : c.status === 'FAIL' ? 'concern' : ''}>
                    <td className="imp">{ICON[c.status]}</td><td><strong>{c.label}</strong>{c.detail && <div className="muted small">{c.detail}</div>}</td>
                  </tr>
                ))}
              </tbody></table>
            </>
          )}
        </Card>
        <Card title="Guardrails in force">
          <ul className="bullets small">
            <li><strong>Prompt validation</strong> — size limit, prompt-injection and jailbreak phrases, hidden (zero-width) characters, encoded payloads, spam, and customers asking for other people's records are refused before the model is called.</li>
            <li><strong>Record access</strong> — every AI tool call uses the user's own token; results are re-checked and any record belonging to another customer is withheld and logged.</li>
            <li><strong>PII</strong> — card, Aadhaar, PAN, phone and email numbers are masked in logs, memory and answers; KYC and claim assessments never send names or ID numbers to the model.</li>
            <li><strong>Human in the loop</strong> — the AI never rejects a claim; claims above ₹5 lakh need two approvers; KYC and underwriting refer unclear cases to a person.</li>
          </ul>
        </Card>
      </div>
      <Card title="AI audit trail">
        <div className="tabs">{FILTERS.map(([k, l]) => <button key={k} className={filter === k ? 'tab active' : 'tab'} onClick={() => setFilter(k)}>{l}</button>)}</div>
        {!audit.data?.items?.length ? <Empty>No entries.</Empty> : (
          <table className="table compact">
            <thead><tr><th>When</th><th>Who</th><th>Role</th><th>What</th><th>Detail</th><th>Outcome</th></tr></thead>
            <tbody>
              {audit.data.items.map((a) => (
                <tr key={a.id}>
                  <td className="small">{new Date(a.created_at * 1000).toLocaleString('en-IN')}</td>
                  <td className="small">{a.session_id === 'system' ? 'background AI' : a.user_id?.slice(0, 8)}</td>
                  <td>{a.role}</td><td className="small">{a.tool}</td>
                  <td className="small muted" style={{ maxWidth: 280, overflow: 'hidden', textOverflow: 'ellipsis' }}>{a.args_redacted}</td>
                  <td><Badge value={String(a.outcome).split(' ')[0]} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
