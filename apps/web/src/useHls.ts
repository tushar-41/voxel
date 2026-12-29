import Hls, { ErrorTypes, Events } from 'hls.js';
import { useCallback, useEffect, useRef, useState } from 'react';

const RETRY_MS = 2000;
const MAX_FAILURES = 4;

/**
 * Plays `src` in the returned video element, with the browser's own HLS where hls.js cannot run.
 * A live stream is retried for as long as it is mounted, because its playlist may not exist yet.
 */
export function useHls(src: string, live: boolean) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [levels, setLevels] = useState<{ index: number; height: number }[]>([]);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const video = videoRef.current!;
    let timer: number | undefined;
    let failures = 0;
    const play = () => void video.play().catch(() => {});
    const onData = () => setState('ready');
    const retry = (action: () => void) => {
      clearTimeout(timer);
      if (!live && ++failures >= MAX_FAILURES) setState('failed');
      else timer = window.setTimeout(action, RETRY_MS);
    };
    video.addEventListener('loadeddata', onData);

    let release: () => void;
    if (Hls.isSupported()) {
      const hls = new Hls();
      hlsRef.current = hls;
      hls.on(Events.MANIFEST_PARSED, (_, data) => {
        setLevels(data.levels.map(({ height }, index) => ({ index, height })));
        play();
      });
      hls.on(Events.FRAG_BUFFERED, () => {
        failures = 0;
      });
      hls.on(Events.ERROR, (_, error) => {
        if (!error.fatal) return;
        retry(() => {
          if (error.type === ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
          else if (error.type === ErrorTypes.NETWORK_ERROR && hls.levels.length) hls.startLoad();
          else hls.loadSource(src);
        });
      });
      hls.loadSource(src);
      hls.attachMedia(video);
      release = () => {
        hls.destroy();
        hlsRef.current = null;
      };
    } else {
      const load = () => {
        video.src = src;
        play();
      };
      const onError = () => retry(load);
      video.addEventListener('error', onError);
      load();
      release = () => {
        video.removeEventListener('error', onError);
        video.removeAttribute('src');
        video.load();
      };
    }
    return () => {
      clearTimeout(timer);
      video.removeEventListener('loadeddata', onData);
      release();
    };
  }, [src, live, attempt]);

  const retry = useCallback(() => {
    setState('loading');
    setAttempt((n) => n + 1);
  }, []);
  /** -1 lets the player choose. */
  const setLevel = useCallback((index: number) => {
    if (hlsRef.current) hlsRef.current.currentLevel = index;
  }, []);
  return { videoRef, state, levels, setLevel, retry };
}
