// Small shared UI primitives. Keep this file presentational only — no API calls.

const TONE = {
  ACTIVE: 'ok', PAID: 'ok', APPROVED: 'ok', VERIFIED: 'ok', SUCCESS: 'ok',
  PENDING_PAYMENT: 'warn', PENDING: 'warn', SUBMITTED: 'warn', UNDER_REVIEW: 'info',
  REJECTED: 'bad', CANCELLED: 'bad', FAILED: 'bad', EXPIRED: 'muted', NOT_SUBMITTED: 'muted',
  LOW: 'ok', MEDIUM: 'warn', HIGH: 'bad',
  VERIFY: 'ok', PENDING_UNDERWRITING: 'warn', DECLINED: 'bad', AUTO_APPROVED: 'ok', REFERRED: 'warn',
  RISK_NONE: 'ok', RISK_LOW: 'info', RISK_MEDIUM: 'warn', RISK_HIGH: 'bad', TIER_1: 'muted', TIER_2: 'info', TIER_3: 'warn',
  DOC_VALID: 'ok', DOC_PENDING: 'muted', DOC_NEEDS_REVIEW: 'info', DOC_SUSPICIOUS: 'warn', DOC_INVALID: 'bad',
  COVERED: 'ok', PARTLY_COVERED: 'warn', NOT_COVERED: 'bad',
  BLOCKED: 'bad', DENIED: 'bad', DENIED_RECORD: 'bad', OK: 'ok', DOWN: 'bad', DEGRADED: 'warn',
  PUBLIC: 'info', PRIVATE: 'muted',
  APPROVE: 'ok', REVIEW: 'warn', REJECT: 'bad', DOCUMENTS_NEEDED: 'warn', DOCUMENTS_COMPLETE: 'ok',
};

export const Badge = ({ value, label }) => <span className={`badge ${TONE[value] || 'muted'}`}>{label || String(value).replace(/_/g, ' ')}</span>;

export const PageHeader = ({ title, subtitle, action }) => (
  <header className="page-header">
    <div>
      <h1>{title}</h1>
      {subtitle && <p className="muted">{subtitle}</p>}
    </div>
    {action}
  </header>
);

export const Card = ({ title, children, className = '' }) => (
  <section className={`card ${className}`}>
    {title && <h3>{title}</h3>}
    {children}
  </section>
);

export const Stat = ({ label, value, hint }) => (
  <div className="stat">
    <div className="stat-value">{value}</div>
    <div className="stat-label">{label}</div>
    {hint && <div className="muted small">{hint}</div>}
  </div>
);

export const Empty = ({ children }) => <div className="empty">{children}</div>;
export const ErrorNote = ({ error }) => (error ? <div className="error">{error}</div> : null);
export const Loading = () => <div className="muted">Loading…</div>;

export function Field({ label, children, hint }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small className="muted">{hint}</small>}
    </label>
  );
}
