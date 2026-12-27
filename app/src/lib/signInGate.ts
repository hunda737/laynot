import type { SessionStatus } from '@/store/useSessionStore';

/** open: show the screen. wait: signing in. telegram: no account here, only Telegram can give one. retry: the server is unreachable. */
export type SignInGate = 'open' | 'wait' | 'telegram' | 'retry';

export function signInGate(live: boolean, status: SessionStatus): SignInGate {
  if (!live || status === 'ready') return 'open';
  if (status === 'signedOut') return 'telegram';
  return status === 'error' ? 'retry' : 'wait';
}
