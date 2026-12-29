import { useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';
import { useResource, type Room } from '../api';
import { Call } from '../call/Call';
import { PreJoin, type Choices } from '../call/PreJoin';
import { Loading, Page, Problem } from '../ui';

export function Component() {
  const { id = '' } = useParams();
  return <RoomPage key={id} id={id} />;
}

function RoomPage({ id }: { id: string }) {
  const navigate = useNavigate();
  const { data, error, reload } = useResource<{ room: Room }>(`/rooms/${id}`);
  const [choices, setChoices] = useState<Choices>();
  const [attempt, setAttempt] = useState(0);
  const room = data?.room;

  if (room?.role === 'viewer') return <Navigate to={`/rooms/${id}/watch`} replace />;
  if (room && choices) {
    return (
      <Call
        key={attempt}
        info={room}
        choices={choices}
        onRejoin={() => setAttempt(attempt + 1)}
        onLeave={() => void navigate('/')}
      />
    );
  }
  return (
    <Page title={room?.name ?? 'Room'}>
      {room && <PreJoin room={room} onJoin={setChoices} />}
      {error && !room && <Problem title="Could not open this room" detail={error.message} onRetry={reload} />}
      {!room && !error && <Loading label="Opening the room…" />}
    </Page>
  );
}
