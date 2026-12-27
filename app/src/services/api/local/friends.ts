import { BOTS } from '@/data/players';
import { botForCode, checkAddFriend, nextDemoFriend } from '@/lib/friends';
import { nowTs } from '@/store/useGameStore';
import { useSocial } from '@/store/useSocialStore';
import type { Friend, FriendsApi } from '../contracts';

const toFriend = (f: { id: string; botId: string }): Friend => {
  const bot = BOTS.find((b) => b.id === f.botId);
  return { id: f.id, name: bot?.name ?? 'Friend', city: bot?.city ?? '' };
};

/**
 * The friends server, played by the phone. It applies the server's rules (real code, not
 * yours, no duplicates, a size limit). It cannot look up who owns a code, so the same code
 * always becomes the same demo player, and friendship is not mutual until a server exists.
 */
export const localFriends: FriendsApi = {
  async getMine() {
    const { profileId, friends } = useSocial.getState();
    return { code: profileId, friends: friends.map(toFriend) };
  },

  async add(code) {
    const { profileId, friends, setFriends } = useSocial.getState();
    const refused = checkAddFriend({ ownCode: profileId, friendIds: friends.map((f) => f.id), code });
    if (refused) return refused;
    const bot = botForCode(
      code,
      friends.map((f) => f.botId),
    );
    if (!bot) return { ok: false, reason: 'full' };
    const entry = { id: code, botId: bot.id, addedAt: nowTs() };
    setFriends([...friends, entry]);
    return { ok: true, friend: toFriend(entry) };
  },

  async remove(id) {
    const { friends, setFriends } = useSocial.getState();
    setFriends(friends.filter((f) => f.id !== id));
  },
};

/** Demo control: someone adds the player as a friend. Returns their name, or null when nobody is left. */
export function demoFriendAdds(): string | null {
  const { friends, setFriends } = useSocial.getState();
  const bot = nextDemoFriend(friends.map((f) => f.botId));
  if (!bot) return null;
  setFriends([...friends, { id: `demo${bot.id.replace(/\D/g, '').padStart(5, '0')}`, botId: bot.id, addedAt: nowTs() }]);
  return bot.name;
}

/** The demo players standing in for this player's friends, for boards. */
export function friendBots() {
  const ids = new Set(useSocial.getState().friends.map((f) => f.botId));
  return BOTS.filter((b) => ids.has(b.id));
}
