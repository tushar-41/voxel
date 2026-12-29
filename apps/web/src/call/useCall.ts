import { DisconnectReason, Room, RoomEvent } from 'livekit-client';
import { useEffect, useReducer, useState } from 'react';
import { api, ApiError, type Room as RoomInfo } from '../api';
import { deviceProblem } from './devices';
import type { Choices } from './PreJoin';

const CHAT_TOPIC = 'lk.chat';

export type Message = { id: number; from: string; mine: boolean; text: string };
/** Starting: requested, but nothing is captured yet. */
export type Status = {
  live: boolean;
  liveStarting?: boolean;
  recording: boolean;
  recordingStarting?: boolean;
};

/** Events after which the screen reads the room again. */
const CHANGES = [
  RoomEvent.Connected,
  RoomEvent.Reconnecting,
  RoomEvent.SignalReconnecting,
  RoomEvent.Reconnected,
  RoomEvent.ParticipantConnected,
  RoomEvent.ParticipantDisconnected,
  RoomEvent.ParticipantNameChanged,
  RoomEvent.TrackSubscribed,
  RoomEvent.TrackUnsubscribed,
  RoomEvent.TrackMuted,
  RoomEvent.TrackUnmuted,
  RoomEvent.LocalTrackPublished,
  RoomEvent.LocalTrackUnpublished,
  RoomEvent.ActiveSpeakersChanged,
  RoomEvent.AudioPlaybackStatusChanged,
] as const;

function parseStatus(metadata: string | undefined): Status | undefined {
  try {
    const { live, liveStarting, recording, recordingStarting } = JSON.parse(metadata ?? '');
    return {
      live: live === true,
      liveStarting: liveStarting === true,
      recording: recording === true,
      recordingStarting: recordingStarting === true,
    };
  } catch {
    return undefined;
  }
}

function disconnectMessage(reason?: DisconnectReason) {
  switch (reason) {
    case DisconnectReason.DUPLICATE_IDENTITY:
      return 'You joined this call from another tab or device.';
    case DisconnectReason.PARTICIPANT_REMOVED:
      return 'You were removed from the call.';
    case DisconnectReason.ROOM_DELETED:
    case DisconnectReason.ROOM_CLOSED:
      return 'The call has ended.';
    default:
      return 'The connection to the call was lost.';
  }
}

/** Owns one LiveKit connection for as long as the component is mounted. */
export function useCall(info: RoomInfo, choices: Choices) {
  const [room, setRoom] = useState<Room>();
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [status, setStatus] = useState<Status>({ live: info.live, recording: info.recording });
  const [messages, setMessages] = useState<Message[]>([]);

  const addMessage = (message: Omit<Message, 'id'>) =>
    setMessages((old) => [...old, { ...message, id: old.length }]);

  useEffect(() => {
    let active = true;
    const next = new Room({
      adaptiveStream: true,
      dynacast: true,
      videoCaptureDefaults: { deviceId: choices.cameraId || undefined },
      audioCaptureDefaults: { deviceId: choices.microphoneId || undefined },
    });
    for (const event of CHANGES) next.on(event, () => active && refresh());
    next.on(RoomEvent.RoomMetadataChanged, (metadata) => {
      const changed = parseStatus(metadata);
      if (active && changed) setStatus(changed);
    });
    next.on(RoomEvent.Disconnected, (reason) => {
      if (active) setProblem((old) => old || disconnectMessage(reason));
    });
    next.registerTextStreamHandler(CHAT_TOPIC, async (reader, { identity }) => {
      const from = next.remoteParticipants.get(identity)?.name || identity;
      const text = await reader.readAll().catch(() => '');
      if (active && text) addMessage({ from, text, mine: false });
    });

    const start = async () => {
      // Tokens expire after ten minutes, so this one is requested only now.
      const { token, url } = await api<{ token: string; url: string }>(`/rooms/${info.id}/token`, {
        method: 'POST',
      });
      if (!active) return;
      await next.connect(url, token);
      if (!active) return;
      const current = parseStatus(next.metadata);
      if (current) setStatus(current);
      setRoom(next);

      const me = next.localParticipant;
      const report = (kind: 'camera' | 'microphone') => (cause: unknown) => {
        if (active) setNotice(deviceProblem(cause, kind));
      };
      if (choices.microphone) await me.setMicrophoneEnabled(true).catch(report('microphone'));
      if (active && choices.camera) await me.setCameraEnabled(true).catch(report('camera'));
    };
    start().catch((cause) => {
      if (!active) return;
      setProblem(cause instanceof ApiError ? cause.message : 'Could not connect to the call.');
    });

    return () => {
      active = false;
      void next.disconnect();
    };
  }, [info.id, choices]);

  const sendMessage = async (text: string) => {
    if (!room) return;
    await room.localParticipant.sendText(text, { topic: CHAT_TOPIC });
    addMessage({ from: 'You', text, mine: true });
  };

  return { room, problem, notice, setNotice, status, setStatus, messages, sendMessage };
}
