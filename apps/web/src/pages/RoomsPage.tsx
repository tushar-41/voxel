import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, messageOf, useResource, type Room } from '../api';
import { Button, ErrorText, formatDate, Icon, Loading, Page } from '../ui';

const roleNames = { host: 'Host', speaker: 'Speaker', viewer: 'Viewer' };

export function RoomsPage() {
  const { data, error, reload } = useResource<{ rooms: Room[] }>('/rooms', () => 10_000);

  return (
    <Page title="Rooms">
      <h1>Rooms</h1>
      <div className="starts">
        <CreateRoom />
        <JoinRoom />
      </div>
      {error && !data && (
        <>
          <ErrorText>{error.message}</ErrorText>
          <Button onClick={reload}>Try again</Button>
        </>
      )}
      {!data && !error && <Loading label="Loading your rooms…" />}
      {data?.rooms.length === 0 && (
        <p className="empty">You have no rooms yet. Create one, or join with an invite link.</p>
      )}
      {!!data?.rooms.length && (
        <ul className="rows">
          {data.rooms.map((room) => (
            <li key={room.id} className="row linked">
              <span className="badge" aria-hidden="true">
                {[...room.name][0]?.toUpperCase()}
              </span>
              <div className="row-main">
                <Link className="row-title" to={`/rooms/${room.id}${room.role === 'viewer' ? '/watch' : ''}`}>
                  {room.name}
                </Link>
                <small>Created {formatDate(room.createdAt)}</small>
              </div>
              <span className="indicators">
                {room.recording && <span className="tally recording">Recording</span>}
                {room.live && <span className="tally live">Live</span>}
              </span>
              <span className="role">{roleNames[room.role]}</span>
              <Link className="row-link" to={`/rooms/${room.id}/recordings`} aria-label={`Recordings of ${room.name}`}>
                Recordings
              </Link>
              <Icon name="arrow" />
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}

function CreateRoom() {
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get('name')).trim();
    if (!name) return setError('Give the room a name.');
    setBusy(true);
    setError('');
    try {
      const { room } = await api<{ room: Room }>('/rooms', { method: 'POST', body: { name } });
      void navigate(`/rooms/${room.id}`);
    } catch (cause) {
      setError(messageOf(cause));
      setBusy(false);
    }
  };

  return (
    <form className="card create" onSubmit={submit}>
      <label className="field">
        Room name
        <input name="name" required maxLength={80} autoComplete="off" />
      </label>
      <Button type="submit" variant="primary" trail="plus" busy={busy}>
        Create room
      </Button>
      <small>Always makes a new room, even if the name is already used.</small>
      <ErrorText>{error}</ErrorText>
    </form>
  );
}

/** Accepts a whole invite link or only its code. */
const inviteCodeIn = (text: string) => /^(?:.*\/join\/)?([\w-]{22})\/?$/.exec(text.trim())?.[1];

function JoinRoom() {
  const navigate = useNavigate();
  const [error, setError] = useState('');

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const invite = String(new FormData(event.currentTarget).get('invite'));
    const code = inviteCodeIn(invite);
    if (code) return void navigate(`/join/${code}`);
    setError(
      invite.includes('/rooms/')
        ? 'That is the room address, not an invite. Ask the host to press "Copy speaker link" in the call.'
        : 'That is not an invite link or code. A room name does not work here.',
    );
  };

  return (
    <form className="card create" onSubmit={submit}>
      <label className="field">
        Invite link or code
        <input name="invite" required autoComplete="off" spellCheck={false} />
      </label>
      <Button type="submit" trail="arrow">
        Join room
      </Button>
      <small>The host gets it in the call with "Copy speaker link".</small>
      <ErrorText>{error}</ErrorText>
    </form>
  );
}
