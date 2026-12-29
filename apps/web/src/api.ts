import { useCallback, useEffect, useRef, useState } from 'react';

export type User = { id: string; email: string; displayName: string };
export type Role = 'host' | 'speaker' | 'viewer';
export type Room = {
  id: string;
  name: string;
  role: Role;
  createdAt: string;
  live: boolean;
  recording: boolean;
  invites?: { speaker: string; viewer: string };
};
export type Recording = {
  id: string;
  status: 'recording' | 'processing' | 'ready' | 'failed';
  createdAt: string;
};

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

let onSignedOut = () => {};
/** Called when a request finds that the session is no longer valid. */
export const setSignedOutHandler = (handler: () => void) => {
  onSignedOut = handler;
};

type Options = { method?: string; body?: unknown; signal?: AbortSignal };

export async function api<T = void>(path: string, { method = 'GET', body, signal }: Options = {}) {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      signal,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiError(0, 'Could not reach the server. Check your connection and try again.');
  }
  const data = res.status === 204 ? undefined : await res.json().catch(() => undefined);
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/auth/')) onSignedOut();
    throw new ApiError(res.status, data?.error ?? 'Something went wrong. Try again.');
  }
  return data as T;
}

export const messageOf = (error: unknown) =>
  error instanceof ApiError ? error.message : 'Something went wrong. Try again.';

type Resource<T> = { path: string; data?: T; error?: ApiError };

/**
 * Loads `path`, and again every `pollMs(data)` while that returns a number.
 * A failed refresh keeps the data already shown, unless access was lost.
 */
export function useResource<T>(path: string, pollMs?: (data: T) => number | false) {
  const [state, setState] = useState<Resource<T>>({ path });
  const [attempt, setAttempt] = useState(0);
  const poll = useRef(pollMs);
  useEffect(() => {
    poll.current = pollMs;
  });

  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    let latest: T | undefined;

    const load = async () => {
      try {
        latest = await api<T>(path, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setState({ path, data: latest });
      } catch (cause) {
        if (controller.signal.aborted) return;
        const error = cause instanceof ApiError ? cause : new ApiError(0, messageOf(cause));
        const lostAccess = [401, 403, 404].includes(error.status);
        setState((old) => ({ path, data: lostAccess ? undefined : old.data, error }));
        if (lostAccess) return;
      }
      const wait = latest !== undefined && poll.current?.(latest);
      if (wait) timer = window.setTimeout(load, wait);
    };
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [path, attempt]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  const current = state.path === path ? state : { path };
  return { data: current.data, error: current.error, reload };
}
