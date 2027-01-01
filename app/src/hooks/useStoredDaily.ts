import { useCallback, useEffect, useState } from 'react';

import { useLiveDaily } from '@/store/useLiveDailyStore';
import { useSession } from '@/store/useSessionStore';

/**
 * Live keeps the Daily result on the server, so a reload starts without it. Reads it back when `missing`.
 * `waiting` until the server has answered; only then is a still missing result really not there.
 */
export function useStoredDaily(missing: boolean): { waiting: boolean; failed: boolean; retry: () => void } {
  const status = useSession((s) => s.status);
  const start = useSession((s) => s.start);
  const [answer, setAnswer] = useState<'none' | 'ok' | 'failed'>('none');
  const [attempt, setAttempt] = useState(0);
  const ready = status === 'ready';

  useEffect(() => {
    if (!missing || !ready) return;
    let left = false;
    void useLiveDaily
      .getState()
      .refresh()
      .then((ok) => !left && setAnswer(ok ? 'ok' : 'failed'));
    return () => {
      left = true;
    };
  }, [missing, ready, attempt]);

  const retry = useCallback(() => {
    setAnswer('none');
    if (ready) setAttempt((n) => n + 1);
    else void start();
  }, [ready, start]);

  const failed = status === 'error' || answer === 'failed';
  return { waiting: missing && (failed || answer === 'none'), failed: missing && failed, retry };
}
