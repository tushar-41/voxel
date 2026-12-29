import { useEffect, useState } from 'react';

type Kind = 'camera' | 'microphone';

export function deviceProblem(error: unknown, kind: Kind) {
  switch ((error as Error | undefined)?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return `Your ${kind} is blocked. Allow it in the browser's site settings, then turn it on again.`;
    case 'NotFoundError':
    case 'OverconstrainedError':
      return `No ${kind} was found. Connect one, then turn it on again.`;
    case 'NotReadableError':
    case 'AbortError':
      return `Your ${kind} did not start. Another app may be using it.`;
    default:
      return `Your ${kind} could not be started.`;
  }
}

/** Opens one device while `on`, and always releases it afterwards. */
export function usePreview(kind: Kind, on: boolean, deviceId: string) {
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [error, setError] = useState<unknown>();

  useEffect(() => {
    if (!on) return;
    let active = true;
    let opened: MediaStream | undefined;
    const wanted = deviceId ? { deviceId: { exact: deviceId } } : true;
    const open = async () => {
      try {
        // mediaDevices is missing on pages not served over HTTPS or localhost.
        const result = await navigator.mediaDevices.getUserMedia(
          kind === 'camera' ? { video: wanted } : { audio: wanted },
        );
        if (!active) return stop(result);
        opened = result;
        setStream(result);
      } catch (cause) {
        if (active) setError(cause);
      }
    };
    void open();
    return () => {
      active = false;
      if (opened) stop(opened);
      setStream(null);
      setError(undefined);
    };
  }, [kind, on, deviceId]);

  return { stream, error };
}

const stop = (stream: MediaStream) => stream.getTracks().forEach((track) => track.stop());

/** Reads the device list again when a stream opens, because only then are names visible. */
export function useDevices(...streams: (MediaStream | null)[]) {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  useEffect(() => {
    const media = navigator.mediaDevices;
    if (!media) return;
    let active = true;
    const read = () =>
      media.enumerateDevices().then(
        (list) => active && setDevices(list),
        () => {},
      );
    void read();
    media.addEventListener('devicechange', read);
    return () => {
      active = false;
      media.removeEventListener('devicechange', read);
    };
  }, streams);
  return devices;
}
