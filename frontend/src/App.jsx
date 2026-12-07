import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './auth/AuthContext.jsx';
import Layout from './components/Layout.jsx';
import Landing from './pages/Landing.jsx';
import Verify from './pages/Verify.jsx';
import Login from './pages/Login.jsx';
import Register from './pages/Register.jsx';
import ClientDashboard from './pages/client/ClientDashboard.jsx';
import GetQuote from './pages/client/GetQuote.jsx';
import MyPolicies from './pages/client/MyPolicies.jsx';
import MyClaims from './pages/client/MyClaims.jsx';
import Payments from './pages/client/Payments.jsx';
import Profile from './pages/client/Profile.jsx';
import Documents from './pages/client/Documents.jsx';
import AdminDashboard from './pages/admin/AdminDashboard.jsx';
import ClaimsReview from './pages/admin/ClaimsReview.jsx';
import Customers from './pages/admin/Customers.jsx';
import AdminDocuments from './pages/admin/AdminDocuments.jsx';
import Applications from './pages/admin/Applications.jsx';
import AiControls from './pages/admin/AiControls.jsx';

function RequireRole({ role, children }) {
  const { user } = useAuth();
  if (!user) return <Navigate to="/login" replace />;
  if (role && user.role !== role) return <Navigate to={user.role === 'ADMIN' ? '/admin' : '/app'} replace />;
  return <Layout>{children}</Layout>;
}

export default function App() {
  const { user } = useAuth();
  const home = !user ? '/' : user.role === 'ADMIN' ? '/admin' : '/app';
  return (
    <Routes>
      <Route path="/" element={<Landing />} />
      <Route path="/verify" element={<Verify />} />
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />

      <Route path="/app" element={<RequireRole role="CLIENT"><ClientDashboard /></RequireRole>} />
      <Route path="/app/quote" element={<RequireRole role="CLIENT"><GetQuote /></RequireRole>} />
      <Route path="/app/policies" element={<RequireRole role="CLIENT"><MyPolicies /></RequireRole>} />
      <Route path="/app/claims" element={<RequireRole role="CLIENT"><MyClaims /></RequireRole>} />
      <Route path="/app/payments" element={<RequireRole role="CLIENT"><Payments /></RequireRole>} />
      <Route path="/app/documents" element={<RequireRole role="CLIENT"><Documents /></RequireRole>} />
      <Route path="/app/profile" element={<RequireRole role="CLIENT"><Profile /></RequireRole>} />

      <Route path="/admin" element={<RequireRole role="ADMIN"><AdminDashboard /></RequireRole>} />
      <Route path="/admin/claims" element={<RequireRole role="ADMIN"><ClaimsReview /></RequireRole>} />
      <Route path="/admin/customers" element={<RequireRole role="ADMIN"><Customers /></RequireRole>} />
      <Route path="/admin/documents" element={<RequireRole role="ADMIN"><AdminDocuments /></RequireRole>} />
      <Route path="/admin/applications" element={<RequireRole role="ADMIN"><Applications /></RequireRole>} />
      <Route path="/admin/ai" element={<RequireRole role="ADMIN"><AiControls /></RequireRole>} />

      <Route path="*" element={<Navigate to={home} replace />} />
    </Routes>
  );
}
