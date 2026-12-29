import { ConnectionState, Track } from 'livekit-client';
import { useRef, useState, type CSSProperties } from 'react';
import type { Room } from '../api';
import { Button, Indicators, Loading, Problem, useTitle, type IconName } from '../ui';
import { Chat } from './Chat';
import { deviceProblem } from './devices';
import { HostControls } from './HostControls';
import type { Choices } from './PreJoin';
import { CameraTile, RemoteAudio, ScreenTile } from './Tiles';
import { useCall } from './useCall';

type Props = { info: Room; choices: Choices; onRejoin: () => void; onLeave: () => void };
type Source = 'microphone' | 'camera' | 'screen';

export function Call({ info, choices, onRejoin, onLeave }: Props) {
  const { room, problem, notice, setNotice, status, setStatus, messages, sendMessage } = useCall(info, choices);
  const [busy, setBusy] = useState<Source>();
  const [chatOpen, setChatOpen] = useState(false);
  const [seen, setSeen] = useState(0);
  const chatButton = useRef<HTMLButtonElement>(null);
  useTitle(info.name);

  if (problem) {
    return <Problem title="You are not in the call" detail={problem} onRetry={onRejoin} retryLabel="Join again" />;
  }
  if (!room) return <Loading label={`Joining ${info.name}…`} />;

  const me = room.localParticipant;
  const others = [...room.remoteParticipants.values()];
  const people = [me, ...others];
  const sharing = people.filter((p) => p.getTrackPublication(Track.Source.ScreenShare)?.track);
  const unread = chatOpen ? 0 : messages.length - seen;

  const toggle = async (source: Source) => {
    setBusy(source);
    setNotice('');
    try {
      if (source === 'microphone') await me.setMicrophoneEnabled(!me.isMicrophoneEnabled);
      if (source === 'camera') await me.setCameraEnabled(!me.isCameraEnabled);
      if (source === 'screen') await me.setScreenShareEnabled(!me.isScreenShareEnabled, { audio: true });
    } catch (cause) {
      if (source !== 'screen') setNotice(deviceProblem(cause, source));
      // Closing the browser's screen picker is a choice, not an error.
      else if ((cause as Error).name !== 'NotAllowedError') setNotice('Your screen could not be shared.');
    } finally {
      setBusy(undefined);
    }
  };

  const showChat = (open: boolean) => {
    setSeen(messages.length);
    setChatOpen(open);
    if (!open) chatButton.current?.focus();
  };

  const control = (source: Source, on: boolean, label: string, icon: IconName, active = false) => (
    <Button aria-label={label} icon={icon} busy={busy === source} data-off={!on || undefined} data-active={active || undefined} onClick={() => toggle(source)}>
      <span>{label}</span>
    </Button>
  );

  return (
    <div className="call">
      <header className="call-bar">
        <h1>{info.name}</h1>
        <Indicators {...status} />
        {info.role === 'host' && (
          <HostControls
            info={info}
            status={status}
            onStatus={(change) => setStatus((old) => ({ ...old, ...change }))}
            onNotice={setNotice}
          />
        )}
      </header>

      <div className="call-messages">
        {room.state !== ConnectionState.Connected && (
          <p className="banner" role="status">
            Connection lost. Reconnecting…
          </p>
        )}
        {!room.canPlaybackAudio && (
          <p className="banner">
            Your browser is blocking sound.
            <Button variant="primary" onClick={() => void room.startAudio().catch(() => {})}>
              Turn on sound
            </Button>
          </p>
        )}
        {notice && (
          <p className="banner" role="status">
            <span>{notice}</span>
            <Button icon="close" onClick={() => setNotice('')}>Dismiss</Button>
          </p>
        )}
      </div>

      <main className="stage" data-sharing={sharing.length > 0 || undefined}>
        {sharing.length > 0 && (
          <div className="screens">
            {sharing.map((p) => (
              <ScreenTile key={p.identity} participant={p} />
            ))}
          </div>
        )}
        <div className="tiles" style={gridStyle(people.length)}>
          {people.map((p) => (
            <CameraTile key={p.identity} participant={p} />
          ))}
        </div>
        {chatOpen && <Chat messages={messages} onSend={sendMessage} onClose={() => showChat(false)} />}
      </main>
      <RemoteAudio participants={others} />

      <div className="controls" role="group" aria-label="Call controls">
        {me.isMicrophoneEnabled
          ? control('microphone', true, 'Mute microphone', 'mic')
          : control('microphone', false, 'Unmute microphone', 'micOff')}
        {me.isCameraEnabled
          ? control('camera', true, 'Turn off camera', 'camera')
          : control('camera', false, 'Turn on camera', 'cameraOff')}
        {/* Phone browsers cannot share a screen. */}
        {'getDisplayMedia' in (navigator.mediaDevices ?? {}) &&
          control('screen', true, me.isScreenShareEnabled ? 'Stop sharing' : 'Share screen', 'screen', me.isScreenShareEnabled)}
        <Button ref={chatButton} aria-label="Chat" icon="chat" aria-expanded={chatOpen} onClick={() => showChat(!chatOpen)}>
          <span>Chat</span>
          {unread > 0 && <b className="unread">{unread}</b>}
        </Button>
        <Button aria-label="Leave call" icon="leave" variant="danger" onClick={onLeave}>
          <span>Leave call</span>
        </Button>
        <span className="sr-only" role="status">
          {unread > 0 && `${unread} unread ${unread === 1 ? 'message' : 'messages'}`}
        </span>
      </div>
    </div>
  );
}

const gridStyle = (count: number) =>
  ({
    '--columns': Math.ceil(Math.sqrt(count)),
    '--columns-narrow': count > 2 ? 2 : 1,
  }) as CSSProperties;
