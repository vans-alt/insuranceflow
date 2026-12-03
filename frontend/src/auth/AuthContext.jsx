import { createContext, useContext, useState, useCallback } from 'react';
import { api, session } from '../api/client.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(() => session.get()?.user || null);

  const handle = useCallback((s) => {
    session.set(s);
    setUser(s.user);
    return s.user;
  }, []);

  const login = (email, password) => api('/auth/login', { method: 'POST', body: { email, password } }).then(handle);
  const register = (fullName, email, password) =>
    api('/auth/register', { method: 'POST', body: { fullName, email, password } }).then(handle);
  const logout = async () => {
    const s = session.get();
    if (s?.refreshToken) await api('/auth/logout', { method: 'POST', body: { refreshToken: s.refreshToken } }).catch(() => {});
    session.clear();
    setUser(null);
  };

  return <AuthContext.Provider value={{ user, login, register, logout }}>{children}</AuthContext.Provider>;
}

export const useAuth = () => useContext(AuthContext);
