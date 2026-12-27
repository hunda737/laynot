import { useCallback, useEffect, useEffectEvent, useState } from 'react';

import { useWantsLive } from '@/services/api';
import { useSession } from '@/store/useSessionStore';

/** True when calls can go out: always in Demo, and in Live once the player is signed in. */
export function useApiReady(): boolean {
  const live = useWantsLive();
  const signedIn = useSession((s) => s.status === 'ready');
  return !live || signedIn;
}

export interface ApiData<T> {
  /** Null until the first answer for the current `key` arrives. A new key never shows the old key's data. */
  data: T | null;
  loading: boolean;
  /** The last load failed and there is nothing to show. */
  failed: boolean;
  refresh: () => void;
}

/**
 * Load something from the API and keep it. `key` names what is loaded (a league id, a
 * period): when it changes the old data is dropped and a new load starts. `tick` lets a
 * caller reload on a timer or when the fake's data changes. Set `enabled` false to skip.
 */
export function useApiData<T>(rawKey: string, load: () => Promise<T>, opts: { enabled?: boolean; tick?: unknown } = {}): ApiData<T> {
  const live = useWantsLive();
  const ready = useApiReady();
  // Switching Demo/Live is a new key, so one mode's data never shows in the other.
  const key = `${live ? 'live' : 'demo'}:${rawKey}`;
  const enabled = (opts.enabled ?? true) && ready;
  const { tick } = opts;
  const [result, setResult] = useState<{ key: string; data: T } | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [manual, setManual] = useState(0);
  const run = useEffectEvent(load);

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    run()
      .then((data) => {
        if (!live) return;
        setResult({ key, data });
        setFailedKey(null);
      })
      .catch(() => live && setFailedKey(key));
    return () => {
      live = false;
    };
  }, [key, enabled, manual, tick]);

  const refresh = useCallback(() => {
    setFailedKey(null);
    setManual((n) => n + 1);
  }, []);

  const data = result?.key === key ? result.data : null;
  const failed = failedKey === key && data === null;
  return { data, loading: enabled && data === null && !failed, failed, refresh };
}
