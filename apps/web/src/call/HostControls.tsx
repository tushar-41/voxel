import { useState, type Dispatch, type SetStateAction } from 'react';
import { api, messageOf, type Room } from '../api';
import { Button } from '../ui';
import type { Status } from './useCall';

type Props = {
  info: Room;
  status: Status;
  onStatus: (change: Partial<Status>) => void;
  onNotice: Dispatch<SetStateAction<string>>;
};

export function HostControls({ info, status, onStatus, onNotice }: Props) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState('');
  const [copied, setCopied] = useState('');

  const run = async (key: 'live' | 'recording', method: 'POST' | 'DELETE', path: string) => {
    setBusy(key);
    onNotice('');
    try {
      await api(`/rooms/${info.id}/${path}`, { method });
      onStatus({ [key]: method === 'POST', [`${key}Starting`]: method === 'POST' });
      if (path === 'recordings/current') {
        onNotice(
          status.recordingStarting
            ? 'Recording cancelled before it started.'
            : "Recording stopped. It will be on the room's recordings page when it is ready.",
        );
      }
    } catch (cause) {
      onNotice(messageOf(cause));
    } finally {
      setBusy('');
    }
  };

  const copy = async (kind: 'speaker' | 'viewer') => {
    const link = `${location.origin}/join/${info.invites?.[kind]}`;
    try {
      await navigator.clipboard.writeText(link);
      const done = `Copied the ${kind} link.`;
      onNotice(done);
      setCopied(kind);
      setTimeout(() => setCopied((old) => (old === kind ? '' : old)), 2000);
      setTimeout(() => onNotice((text) => (text === done ? '' : text)), 4000);
    } catch {
      onNotice(`Copy this ${kind} link: ${link}`);
    }
  };

  return (
    <div className="host" data-open={open || undefined}>
      <Button className="host-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        Host controls
      </Button>
      <div className="host-actions" role="group" aria-label="Host controls">
        {status.recording ? (
          <Button icon="stop" data-active busy={busy === 'recording'} onClick={() => run('recording', 'DELETE', 'recordings/current')}>
            Stop recording
          </Button>
        ) : (
          <Button icon="record" busy={busy === 'recording'} onClick={() => run('recording', 'POST', 'recordings')}>
            Start recording
          </Button>
        )}
        <Button icon={status.live ? 'stop' : 'live'} data-active={status.live || undefined} busy={busy === 'live'} onClick={() => run('live', status.live ? 'DELETE' : 'POST', 'live')}>
          {status.live ? 'End broadcast' : 'Go live'}
        </Button>
        {info.invites && (
          <>
            <Button icon={copied === 'speaker' ? 'check' : 'link'} onClick={() => copy('speaker')}>Copy speaker link</Button>
            <Button icon={copied === 'viewer' ? 'check' : 'eye'} onClick={() => copy('viewer')}>Copy viewer link</Button>
          </>
        )}
      </div>
    </div>
  );
}
