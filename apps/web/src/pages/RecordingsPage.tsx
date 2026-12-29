import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { useResource, type Recording, type Room } from '../api';
import { Button, ErrorText, formatDate, Loading, Page, Problem } from '../ui';
import { useHls } from '../useHls';

const statusText: Record<Recording['status'], string> = {
  recording: 'Recording now',
  processing: 'Being prepared',
  ready: 'Ready',
  failed: 'Could not be prepared',
};
const unfinished = ({ status }: Recording) => status === 'recording' || status === 'processing';

export function Component() {
  const { id = '' } = useParams();
  const room = useResource<{ room: Room }>(`/rooms/${id}`).data?.room;
  // Slower when everything is finished, so a new recording still turns up.
  const { data, error, reload } = useResource<{ recordings: Recording[] }>(`/rooms/${id}/recordings`, (d) =>
    d.recordings.some(unfinished) ? 3000 : 15_000,
  );
  const [playing, setPlaying] = useState('');

  return (
    <Page title="Recordings">
      <div className="page-head">
        <h1>{room ? `Recordings of ${room.name}` : 'Recordings'}</h1>
        {room && (
          <Link to={`/rooms/${id}${room.role === 'viewer' ? '/watch' : ''}`}>
            {room.role === 'viewer' ? 'Watch live' : 'Open the call'}
          </Link>
        )}
      </div>
      {error && !data && <Problem title="Could not load recordings" detail={error.message} onRetry={reload} />}
      {!data && !error && <Loading label="Loading recordings…" />}
      {data?.recordings.length === 0 && (
        <p className="empty">Nothing has been recorded yet. The host can start a recording during a call.</p>
      )}
      {!!data?.recordings.length && (
        <ul className="rows">
          {data.recordings.map((recording) => (
            <li key={recording.id} className="row" data-testid="recording" data-status={recording.status}>
              <div className="row-main">
                <span className="row-title" id={recording.id}>{formatDate(recording.createdAt)}</span>
                <small>{statusText[recording.status]}</small>
              </div>
              {recording.status === 'ready' && playing !== recording.id && (
                <Button trail="play" aria-describedby={recording.id} onClick={() => setPlaying(recording.id)}>
                  Play
                </Button>
              )}
              {playing === recording.id && (
                <>
                  <Button icon="close" onClick={() => setPlaying('')}>Close</Button>
                  <Player id={recording.id} />
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}

function Player({ id }: { id: string }) {
  const { videoRef, state, levels, setLevel, retry } = useHls(`/api/recordings/${id}/hls/master.m3u8`, false);
  const [quality, setQuality] = useState(-1);

  return (
    <div className="recording-player">
      <div className="player">
        <video ref={videoRef} controls playsInline aria-label="Recording" />
      </div>
      {state === 'failed' && (
        <div className="actions">
          <ErrorText>This recording did not load.</ErrorText>
          <Button
            onClick={() => {
              setQuality(-1);
              retry();
            }}
          >
            Try again
          </Button>
        </div>
      )}
      {levels.length > 0 && (
        <div className="quality">
          <label htmlFor="quality">Quality</label>
          <select
            id="quality"
            value={quality}
            onChange={(event) => {
              const level = Number(event.target.value);
              setQuality(level);
              setLevel(level);
            }}
          >
            <option value={-1}>Auto</option>
            {levels
              .toSorted((a, b) => b.height - a.height)
              .map(({ index, height }) => (
                <option key={index} value={index}>
                  {height}p
                </option>
              ))}
          </select>
        </div>
      )}
    </div>
  );
}
