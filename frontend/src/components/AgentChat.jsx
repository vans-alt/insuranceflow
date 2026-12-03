import { useEffect, useRef, useState } from 'react';
import { api } from '../api/client.js';
import { useAuth } from '../auth/AuthContext.jsx';
import ErrorBoundary from './ErrorBoundary.jsx';

/** Anything the API returns becomes displayable text (a non-string value would crash React). */
const toText = (v) => (v == null ? '' : typeof v === 'string' ? v : Array.isArray(v) ? v.map(toText).join('') : v.text ?? JSON.stringify(v));

const SUGGESTIONS = {
  CLIENT: ['What does my health policy cover?', 'Quote me travel insurance to Europe', 'Where is my latest claim?'],
  ADMIN: ['What claims need attention?', 'Review the highest-risk claim', 'Explain the fraud flags on a claim'],
};

/**
 * Floating assistant. The UI half of human-in-the-loop: WRITE actions proposed by the agent
 * come back as `pending_actions` and render as Confirm / Cancel cards. Nothing executes until clicked.
 */
export default function AgentChatSafe() {
  return (
    <ErrorBoundary fallback={(err, reset) => (
      <div className="chat"><div className="chat-body"><div className="msg agent err">
        <div className="bubble">The assistant hit a display error: {String(err?.message || err)}</div>
        <button className="btn sm" onClick={reset}>Reopen chat</button>
      </div></div></div>
    )}>
      <AgentChat />
    </ErrorBoundary>
  );
}

function AgentChat() {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [sessionId, setSessionId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const endRef = useRef(null);

  // Braces matter: an effect's return value is treated as its cleanup function. Newer browsers make
  // scrollIntoView() return a Promise, which React would then try to call → "n is not a function".
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, busy]);

  async function send(text) {
    const message = (text ?? input).trim();
    if (!message || busy) return;
    setInput('');
    setMessages((m) => [...m, { from: 'user', text: message }]);
    setBusy(true);
    try {
      const r = await api('/agent/chat', { method: 'POST', body: { message, session_id: sessionId } });
      setSessionId(r.session_id);
      setMessages((m) => [...m, {
        from: 'agent', text: toText(r?.reply) || 'Sorry — I got an empty reply. Please try again.',
        sources: Array.isArray(r?.sources) ? r.sources : [], actions: Array.isArray(r?.pending_actions) ? r.pending_actions : [],
      }]);
    } catch (e) {
      setMessages((m) => [...m, { from: 'agent', text: `Sorry — ${toText(e?.message)}`, error: true }]);
    } finally {
      setBusy(false);
    }
  }

  async function resolve(action, approve) {
    setMessages((m) => m.map((msg) => ({ ...msg, actions: msg.actions?.map((a) => (a.id === action.id ? { ...a, state: 'working' } : a)) })));
    try {
      const r = await api(`/agent/actions/${action.id}/${approve ? 'confirm' : 'reject'}`, { method: 'POST' });
      const label = r.status === 'EXECUTED' ? 'Done' : r.status === 'REJECTED' ? 'Cancelled' : r.status;
      setMessages((m) => [
        ...m.map((msg) => ({ ...msg, actions: msg.actions?.map((a) => (a.id === action.id ? { ...a, state: label } : a)) })),
        { from: 'agent', text: r.status === 'FAILED' ? `That didn't go through: ${r.result?.error}` : `${label}: ${action.summary}` },
      ]);
    } catch (e) {
      setMessages((m) => [...m, { from: 'agent', text: e.message, error: true }]);
    }
  }

  if (!user) return null; // signed out mid-conversation (e.g. session expired)

  if (!open) {
    return (
      <button className="chat-fab" onClick={() => setOpen(true)} aria-label="Open assistant">
        Ask Ira
      </button>
    );
  }

  return (
    <div className="chat">
      <div className="chat-head">
        <div>
          <strong>Ira</strong> <span className="muted small">AI assistant · can make mistakes</span>
        </div>
        <button className="link" onClick={() => setOpen(false)}>Close</button>
      </div>
      <div className="chat-body">
        {messages.length === 0 && (
          <div className="chat-empty">
            <p className="muted">Hi {user.fullName?.split(' ')[0]} — I can look things up and prepare actions for you to confirm.</p>
            {(SUGGESTIONS[user.role] || []).map((s) => (
              <button key={s} className="chip" onClick={() => send(s)}>{s}</button>
            ))}
          </div>
        )}
        {messages.map((m, i) => (
          <div key={i} className={`msg ${m.from} ${m.error ? 'err' : ''}`}>
            <div className="bubble" style={{ whiteSpace: 'pre-wrap' }}>{toText(m.text)}</div>
            {m.sources?.length > 0 && (
              <div className="sources">Sources: {[...new Set(m.sources.map((s) => toText(s?.source ? `${s.source}${s.section ? ` › ${s.section}` : ''}` : s?.section)))].join(' · ')}</div>
            )}
            {m.actions?.map((a) => (
              <div key={a.id} className="action-card">
                <div className="small muted">Needs your confirmation</div>
                <div>{toText(a.summary)}</div>
                {a.state ? (
                  <div className="small"><strong>{a.state === 'working' ? 'Working…' : a.state}</strong></div>
                ) : (
                  <div className="row">
                    <button className="btn sm" onClick={() => resolve(a, true)}>Confirm</button>
                    <button className="btn sm ghost" onClick={() => resolve(a, false)}>Cancel</button>
                  </div>
                )}
              </div>
            ))}
          </div>
        ))}
        {busy && <div className="msg agent"><div className="bubble typing">Thinking…</div></div>}
        <div ref={endRef} />
      </div>
      <form className="chat-input" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Ask about cover, quotes, claims…" maxLength={4000} />
        <button className="btn" disabled={busy || !input.trim()}>Send</button>
      </form>
    </div>
  );
}
