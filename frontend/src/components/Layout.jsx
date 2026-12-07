import { Link, NavLink, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext.jsx';
import AgentChat from './AgentChat.jsx';

const NAV = {
  CLIENT: [
    ['/app', 'Overview'],
    ['/app/quote', 'Get a quote'],
    ['/app/policies', 'Policies'],
    ['/app/claims', 'Claims'],
    ['/app/payments', 'Payments'],
    ['/app/documents', 'Documents'],
    ['/app/profile', 'Profile & KYC'],
  ],
  ADMIN: [
    ['/admin', 'Operations'],
    ['/admin/applications', 'Applications'],
    ['/admin/claims', 'Claims review'],
    ['/admin/customers', 'Customers & KYC'],
    ['/admin/documents', 'Documents'],
    ['/admin/ai', 'AI controls'],
  ],
};

export default function Layout({ children }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  return (
    <div className="shell">
      <aside className="sidebar">
        <Link to="/" className="brand">
          Insure<span>Flow</span>
        </Link>
        <div className="role-chip">{user.role === 'ADMIN' ? 'Admin console' : 'Customer portal'}</div>
        <nav>
          {NAV[user.role].map(([to, label]) => (
            <NavLink key={to} to={to} end>
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div className="muted small">{user.fullName}</div>
          <button className="link" onClick={async () => { await logout(); navigate('/'); }}>
            Sign out
          </button>
        </div>
      </aside>
      <main className="content">{children}</main>
      <AgentChat />
    </div>
  );
}
