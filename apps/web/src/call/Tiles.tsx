import { Track, type Participant, type RemoteParticipant } from 'livekit-client';
import { useEffect, useRef } from 'react';
import { Icon } from '../ui';

function useAttached<T extends HTMLMediaElement>(track: Track | undefined) {
  const ref = useRef<T>(null);
  useEffect(() => {
    const element = ref.current;
    if (!track || !element) return;
    track.attach(element);
    return () => void track.detach(element);
  }, [track]);
  return ref;
}

function Video({ track, mirrored }: { track: Track; mirrored?: boolean }) {
  const ref = useAttached<HTMLVideoElement>(track);
  return <video ref={ref} className={mirrored ? 'mirrored' : undefined} autoPlay playsInline muted />;
}

function Audio({ track }: { track: Track }) {
  return <audio ref={useAttached<HTMLAudioElement>(track)} autoPlay />;
}

export function CameraTile({ participant }: { participant: Participant }) {
  const camera = participant.getTrackPublication(Track.Source.Camera);
  const name = participant.name || participant.identity;
  const muted = !participant.isMicrophoneEnabled;
  return (
    <div
      className="tile"
      data-testid="participant-tile"
      data-identity={participant.identity}
      data-speaking={participant.isSpeaking || undefined}
    >
      {camera?.track && !camera.isMuted ? (
        <Video track={camera.track} mirrored={participant.isLocal} />
      ) : (
        <span className="initial" aria-hidden="true">
          {[...name][0]?.toUpperCase()}
        </span>
      )}
      <span className="caption">
        {muted && <Icon name="micOff" />}
        <span className="caption-name">{participant.isLocal ? `${name} (you)` : name}</span>
        {muted && <span className="sr-only">, muted</span>}
      </span>
    </div>
  );
}

export function ScreenTile({ participant }: { participant: Participant }) {
  const track = participant.getTrackPublication(Track.Source.ScreenShare)?.track;
  if (!track) return null;
  const owner = participant.isLocal ? 'Your screen' : `${participant.name || participant.identity}'s screen`;
  return (
    <div className="tile screen" data-testid="screen-share">
      <Video track={track} />
      <span className="caption">{owner}</span>
    </div>
  );
}

/** Plays everyone else's sound. Kept apart from the tiles so hiding a tile never silences a person. */
export function RemoteAudio({ participants }: { participants: RemoteParticipant[] }) {
  return participants.flatMap((participant) =>
    [...participant.audioTrackPublications.values()].map(
      (publication) => publication.track && <Audio key={publication.trackSid} track={publication.track} />,
    ),
  );
}
