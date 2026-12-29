import { useEffect, useState, type ComponentProps, type ReactNode } from 'react';
import { Link } from 'react-router';
import { api, messageOf } from './api';
import { useAuth } from './auth';
import type { Status } from './call/useCall';

const icons = {
  mic: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Z M5 11v1a7 7 0 0 0 14 0v-1 M12 19v3',
  micOff:
    'M3 3l18 18 M9 9v3a3 3 0 0 0 5.1 2.1 M15 11V6a3 3 0 0 0-5.9-.8 M5 11v1a7 7 0 0 0 11.5 5.4 M19 11v1c0 .8-.1 1.5-.4 2.2 M12 19v3',
  camera: 'M3 7h11a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1Z M15 11l6-4v10l-6-4',
  cameraOff: 'M3 3l18 18 M7 7H3a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h11 M11 7h3a1 1 0 0 1 1 1v3l6-4v10',
  screen: 'M3 4h18v12H3Z M8 20h8 M12 16v4 M12 12.5V8 M9.5 10L12 7.5l2.5 2.5',
  chat: 'M4 4h16v12H10l-5 4v-4H4Z',
  leave: 'M14 4H5v16h9 M10 12h11 M17 8l4 4-4 4',
  sound: 'M4 9v6h4l5 4V5L8 9Z M16.5 9a4 4 0 0 1 0 6 M19 6.5a8 8 0 0 1 0 11',
  close: 'M6 6l12 12 M18 6L6 18',
  plus: 'M12 5v14 M5 12h14',
  arrow: 'M5 12h14 M13 6l6 6-6 6',
  play: 'M8 5.5v13l10-6.5Z',
  record: 'M12 7a5 5 0 1 0 0 10a5 5 0 1 0 0-10Z',
  stop: 'M7 7h10v10H7Z',
  live: 'M12 11a1 1 0 1 0 0 2a1 1 0 1 0 0-2Z M8.5 8.5a5 5 0 0 0 0 7 M15.5 8.5a5 5 0 0 1 0 7 M5.6 5.6a9 9 0 0 0 0 12.8 M18.4 5.6a9 9 0 0 1 0 12.8',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1 M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z M12 9.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5Z',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  send: 'M12 19V5 M6 11l6-6 6 6',
  logo: 'M12 3l8 4.5v9L12 21l-8-4.5v-9Z M4 7.5l8 4.5 8-4.5 M12 12v9',
};
export type IconName = keyof typeof icons;

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className={`icon icon-${name}`} viewBox="0 0 24 24" aria-hidden="true">
      <path d={icons[name]} />
    </svg>
  );
}

type ButtonProps = ComponentProps<'button'> & {
  busy?: boolean;
  variant?: 'primary' | 'danger';
  icon?: IconName;
  /** An icon in its own inset well after the label, for the main action on a screen. */
  trail?: IconName;
};

/** While busy it ignores clicks but, unlike `disabled`, keeps keyboard focus. */
export function Button({ busy, variant, icon, trail, onClick, className = '', children, ...props }: ButtonProps) {
  // The key makes a changed icon a new element, so it plays its entrance.
  const glyph = (name: IconName) => (busy ? <span className="spinner" /> : <Icon key={name} name={name} />);
  return (
    <button
      type="button"
      {...props}
      className={`button ${variant ?? ''} ${className}`}
      aria-disabled={busy || undefined}
      onClick={(event) => (busy ? event.preventDefault() : onClick?.(event))}
    >
      {icon && glyph(icon)}
      {children}
      {trail && <span className="well">{glyph(trail)}</span>}
    </button>
  );
}

export const Wordmark = () => (
  <span className="wordmark">
    <span className="mark">
      <Icon name="logo" />
    </span>
    Voxel
  </span>
);

export function useTitle(title: string) {
  useEffect(() => {
    document.title = title ? `${title} - Voxel` : 'Voxel';
  }, [title]);
}

export function Page({ title, children }: { title: string; children: ReactNode }) {
  const { user } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useTitle(title);

  const signOut = async () => {
    setBusy(true);
    setError('');
    try {
      await api('/auth/logout', { method: 'POST' });
      // A full load also drops everything the previous user had on screen.
      location.assign('/login');
    } catch (cause) {
      setError(messageOf(cause));
      setBusy(false);
    }
  };

  return (
    <>
      <header className="site-header">
        <Link to="/" className="home">
          <Wordmark />
        </Link>
        <span className="who">{user?.displayName}</span>
        <Button className="quiet" icon="leave" busy={busy} onClick={signOut}>
          Sign out
        </Button>
      </header>
      <main className="page">
        <ErrorText>{error}</ErrorText>
        {children}
      </main>
    </>
  );
}

export const ErrorText = ({ children }: { children?: string }) =>
  children ? (
    <p className="error" role="alert">
      {children}
    </p>
  ) : null;

export const Loading = ({ label = 'Loading…' }: { label?: string }) => (
  <p className="loading" role="status">
    {label}
  </p>
);

type ProblemProps = { title: string; detail: string; onRetry?: () => void; retryLabel?: string };

export function Problem({ title, detail, onRetry, retryLabel = 'Try again' }: ProblemProps) {
  return (
    <section className="problem" role="alert">
      <h1>{title}</h1>
      <p>{detail}</p>
      <div className="actions">
        {onRetry && (
          <Button variant="primary" onClick={onRetry}>
            {retryLabel}
          </Button>
        )}
        <a className="button" href="/">
          Back to rooms
        </a>
      </div>
    </section>
  );
}

/** Everyone in a room must be able to see these, so they appear only when true. */
export function Indicators({ live, liveStarting, recording, recordingStarting }: Status) {
  return (
    <span className="indicators" role="status">
      {recording && recordingStarting && <span className="tally">Starting recording…</span>}
      {recording && !recordingStarting && (
        <span className="tally recording" data-testid="recording-indicator">
          Recording
        </span>
      )}
      {live && liveStarting && <span className="tally">Starting broadcast…</span>}
      {live && !liveStarting && (
        <span className="tally live" data-testid="live-indicator">
          Live
        </span>
      )}
    </span>
  );
}

export const formatDate = (iso: string) =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
