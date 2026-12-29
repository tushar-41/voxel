import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { useResource, type Room } from '../api';
import { Button, Indicators, Loading, Page, Problem } from '../ui';
import { useHls } from '../useHls';

type Phase = 'waiting' | 'live' | 'ending' | 'ended';

export function Component() {
  const { id = '' } = useParams();
  return <WatchPage key={id} id={id} />;
}

function WatchPage({ id }: { id: string }) {
  const { data, error, reload } = useResource<{ room: Room }>(`/rooms/${id}`, () => 4000);
  const [phase, setPhase] = useState<Phase>('waiting');
  const [broadcast, setBroadcast] = useState(0);
  const room = data?.room;

  // Follow the polled state during render, so the player is never dropped for a frame.
  if (room?.live && phase !== 'live') {
    setPhase('live');
    setBroadcast(broadcast + 1);
  } else if (room && !room.live && phase === 'live') {
    setPhase('ending');
  }

  if (!room) {
    return (
      <Page title="Watch">
        {error ? (
          <Problem title="Could not open this room" detail={error.message} onRetry={reload} />
        ) : (
          <Loading label="Opening the broadcast…" />
        )}
      </Page>
    );
  }
  return (
    <Page title={room.name}>
      <div className="page-head">
        <h1>{room.name}</h1>
        <Indicators live={room.live} recording={room.recording} />
      </div>
      {phase === 'live' || phase === 'ending' ? (
        <LivePlayer
          key={broadcast}
          src={`/api/rooms/${id}/live/live.m3u8`}
          ending={phase === 'ending'}
          onEnd={() => setPhase('ended')}
        />
      ) : (
        <div className="player">
          <div className="cover" role="status">
            <strong>{phase === 'ended' ? 'The broadcast has ended' : 'The broadcast has not started'}</strong>
            <span>
              {phase === 'ended'
                ? 'If the host goes live again, it will play here.'
                : 'Keep this page open. It starts by itself when the host goes live.'}
            </span>
          </div>
        </div>
      )}
      <nav className="actions" aria-label="Room">
        {room.role !== 'viewer' && <Link to={`/rooms/${id}`}>Open the call</Link>}
        <Link to={`/rooms/${id}/recordings`}>See recordings</Link>
      </nav>
    </Page>
  );
}

function LivePlayer({ src, ending, onEnd }: { src: string; ending: boolean; onEnd: () => void }) {
  const { videoRef, state } = useHls(src, true);
  const [muted, setMuted] = useState(true);

  // Viewers are several seconds behind the call. Let them see the end before closing the player.
  useEffect(() => {
    if (!ending) return;
    let last = -1;
    const timer = window.setInterval(() => {
      const now = videoRef.current?.currentTime ?? last;
      if (now === last) onEnd();
      last = now;
    }, 1500);
    return () => clearInterval(timer);
  }, [ending, onEnd, videoRef]);

  const unmute = () => {
    const video = videoRef.current!;
    video.muted = false;
    void video.play().catch(() => {});
    video.focus();
  };

  return (
    <>
      <div className="player">
        <video
          ref={videoRef}
          controls={state === 'ready'}
          muted
          playsInline
          tabIndex={-1}
          aria-label="Live broadcast"
          onVolumeChange={(event) => setMuted(event.currentTarget.muted)}
        />
        {state !== 'ready' && (
          <div className="cover" role="status">
            <strong>The broadcast is starting</strong>
            <span>The first pictures can take up to half a minute.</span>
          </div>
        )}
        {state === 'ready' && muted && (
          <Button variant="primary" className="unmute" icon="sound" onClick={unmute}>
            Turn on sound
          </Button>
        )}
      </div>
      {ending && <p role="status">The broadcast has ended. These are the last few seconds.</p>}
    </>
  );
}
