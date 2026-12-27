import { useMemo } from 'react';

import { dayKey } from '@/lib/clock';
import { useIsLive } from '@/services/api';
import { useGame, type Profile } from '@/store/useGameStore';
import { useSession } from '@/store/useSessionStore';

/**
 * The signed-up player, or null for a guest. Demo: the profile saved on this phone. Live: the
 * server account, so a Telegram player who never saw the sign-up form still has a name. "Signed
 * up" means a display name, as on the server.
 */
export function useProfile(): Profile | null {
  const live = useIsLive();
  const local = useGame((s) => s.profile);
  const user = useSession((s) => s.user);
  return useMemo(() => {
    if (!live) return local;
    if (!user?.displayName) return null;
    return {
      name: user.displayName,
      phone: user.phone?.replace(/^\+251/, '') ?? '',
      adult: user.adult,
      joinedDay: user.createdAt ? dayKey(Date.parse(user.createdAt)) : '',
    };
  }, [live, local, user]);
}
