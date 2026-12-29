import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { api, ApiError, messageOf, type Room } from '../api';
import { Loading, Page, Problem } from '../ui';

export function JoinPage() {
  const { code = '' } = useParams();
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    api<{ room: Room }>(`/invites/${encodeURIComponent(code)}/join`, { method: 'POST' })
      .then(({ room }) => {
        if (!active) return;
        void navigate(`/rooms/${room.id}${room.role === 'viewer' ? '/watch' : ''}`, { replace: true });
      })
      .catch((cause) => {
        if (!active) return;
        const unknown = cause instanceof ApiError && cause.status === 404;
        setError(unknown ? 'This link is not valid. Ask the host to send it again.' : messageOf(cause));
      });
    return () => {
      active = false;
    };
  }, [code, navigate, attempt]);

  const retry = () => {
    setError('');
    setAttempt(attempt + 1);
  };
  return (
    <Page title="Joining">
      {error ? (
        <Problem title="Could not join the room" detail={error} onRetry={retry} />
      ) : (
        <Loading label="Joining the room…" />
      )}
    </Page>
  );
}
