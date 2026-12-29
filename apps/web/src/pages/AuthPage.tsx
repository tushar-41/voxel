import { useState, type FormEvent } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router';
import { api, messageOf, type User } from '../api';
import { safeNext, useAuth } from '../auth';
import { Button, ErrorText, useTitle, Wordmark } from '../ui';

export function AuthPage({ mode }: { mode: 'login' | 'signup' }) {
  const signup = mode === 'signup';
  const { user, setUser } = useAuth();
  const [params] = useSearchParams();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useTitle(signup ? 'Create account' : 'Sign in');

  if (user) return <Navigate to={safeNext(params.get('next'))} replace />;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const body = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setError('');
    try {
      const data = await api<{ user: User }>(`/auth/${mode}`, { method: 'POST', body });
      setUser(data.user);
    } catch (cause) {
      setError(messageOf(cause));
      setBusy(false);
    }
  };

  return (
    <main className="auth">
      <Wordmark />
      <div className="card">
        <h1>{signup ? 'Create your account' : 'Sign in'}</h1>
        <form className="stack" onSubmit={submit}>
          {signup && (
            <label className="field">
              Name
              <input name="displayName" autoComplete="name" required maxLength={60} autoFocus />
            </label>
          )}
          <label className="field">
            Email
            <input name="email" type="email" autoComplete="email" required autoFocus={!signup} />
          </label>
          <div className="field">
            <label htmlFor="password">Password</label>
            <input
              id="password"
              name="password"
              type="password"
              autoComplete={signup ? 'new-password' : 'current-password'}
              required
              minLength={signup ? 8 : undefined}
              maxLength={200}
              aria-describedby={signup ? 'password-hint' : undefined}
            />
            {signup && <small id="password-hint">At least 8 characters.</small>}
          </div>
          <ErrorText>{error}</ErrorText>
          <Button type="submit" variant="primary" className="wide" trail="arrow" busy={busy}>
            {signup ? 'Create account' : 'Sign in'}
          </Button>
        </form>
      </div>
      <p>
        {signup ? 'Already have an account? ' : 'New to Voxel? '}
        <Link to={{ pathname: signup ? '/login' : '/signup', search: params.toString() }}>
          {signup ? 'Sign in' : 'Create one'}
        </Link>
      </p>
    </main>
  );
}
