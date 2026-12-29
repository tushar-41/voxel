import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router';
import { api, ApiError, messageOf, setSignedOutHandler, type User } from './api';
import { Loading, Problem } from './ui';

type Auth = { user: User | null; setUser: (user: User | null) => void };
const AuthContext = createContext<Auth | null>(null);

export function useAuth() {
  const auth = useContext(AuthContext);
  if (!auth) throw new Error('useAuth needs AuthProvider');
  return auth;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  // undefined until the server has said who this is.
  const [user, setUser] = useState<User | null>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setSignedOutHandler(() => setUser(null));
    const controller = new AbortController();
    api<{ user: User }>('/auth/me', { signal: controller.signal })
      .then((data) => setUser(data.user))
      .catch((cause) => {
        if (controller.signal.aborted) return;
        if (cause instanceof ApiError && cause.status === 401) setUser(null);
        else setError(messageOf(cause));
      });
    return () => controller.abort();
  }, [attempt]);

  if (user === undefined) {
    if (!error) return <Loading />;
    const retry = () => {
      setError('');
      setAttempt(attempt + 1);
    };
    return <Problem title="Voxel is not available" detail={error} onRetry={retry} />;
  }
  return <AuthContext value={{ user, setUser }}>{children}</AuthContext>;
}

export function RequireAuth() {
  const { user } = useAuth();
  const { pathname, search } = useLocation();
  if (user) return <Outlet />;
  const next = pathname + search;
  return <Navigate to={next === '/' ? '/login' : `/login?next=${encodeURIComponent(next)}`} replace />;
}

/** Where to go after signing in. Only paths inside this site are accepted. */
export function safeNext(next: string | null) {
  if (!next) return '/';
  try {
    const url = new URL(next, location.origin);
    if (url.origin !== location.origin || url.pathname.startsWith('//')) return '/';
    return url.pathname + url.search;
  } catch {
    return '/';
  }
}
