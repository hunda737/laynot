import { useEffect, useRef } from 'react';

import { useWalletSync } from '@/hooks/useEconomy';
import { useWantsLive } from '@/services/api';
import { useLiveDaily } from '@/store/useLiveDailyStore';
import { useLiveGames } from '@/store/useLiveGamesStore';
import { useSession } from '@/store/useSessionStore';

/**
 * Keeps the server session in step with the Settings switch. In Live it signs in (saved
 * session, then Telegram). Signing up is optional: a player who has no session keeps playing
 * on this phone until they choose to sign in. Leaving Live drops the token. Renders nothing.
 */
export function LiveSessionBridge() {
  const live = useWantsLive();
  const status = useSession((s) => s.status);
  const start = useSession((s) => s.start);
  const pause = useSession((s) => s.pause);
  useWalletSync();
  const ready = status === 'ready';

  // Today's mini-game results come from the server in Live; forget everything when leaving it.
  useEffect(() => {
    if (live && ready) void useLiveGames.getState().refresh();
    else {
      useLiveGames.getState().clear();
      useLiveDaily.getState().clear();
    }
  }, [live, ready]);

  // Sharing a phone can move a Telegram player to another account: load that one's results.
  const userId = useSession((s) => s.user?.id);
  const lastUser = useRef(userId);
  useEffect(() => {
    if (userId === undefined) return;
    const moved = lastUser.current !== undefined && lastUser.current !== userId;
    lastUser.current = userId;
    if (!live || !moved) return;
    useLiveGames.getState().clear();
    useLiveDaily.getState().clear();
    void useLiveGames.getState().refresh();
    void useLiveDaily.getState().refresh();
  }, [live, userId]);

  // The launch spinner in the root layout is only for an app that starts in Live. Once screens
  // are up in Demo, switching to Live must not swap them for the spinner: that would remount
  // the navigator and throw the player back to the first screen.
  useEffect(() => {
    if (!live) useSession.setState({ launched: true });
  }, [live]);

  useEffect(() => {
    if (live && status === 'idle') void start();
    else if (!live && status !== 'idle') pause();
  }, [live, status, start, pause]);

  return null;
}
