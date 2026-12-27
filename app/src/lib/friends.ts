import { BOTS, type Bot } from '@/data/players';
import type { AddFriendResult } from '@/services/api/contracts';
import { seeded } from './rng';
import { isReferralCode } from './referral';

/** Most friends one player can have. The server enforces the same limit. */
export const FRIENDS_MAX = 50;

/**
 * Whether a friend code can be added. The same rules the server enforces: a real code,
 * not your own, not someone already on your list, and room on the list.
 */
export function checkAddFriend(opts: { ownCode: string; friendIds: readonly string[]; code: string }): AddFriendResult | null {
  if (!isReferralCode(opts.code)) return { ok: false, reason: 'bad_code' };
  if (opts.code === opts.ownCode) return { ok: false, reason: 'self' };
  if (opts.friendIds.includes(opts.code)) return { ok: false, reason: 'already' };
  if (opts.friendIds.length >= FRIENDS_MAX) return { ok: false, reason: 'full' };
  return null;
}

/**
 * The demo player that stands in for a friend code on this phone. A code carries no name,
 * and a phone cannot ask a server who owns it, so the same code always maps to the same
 * demo player. Players already taken by other friends are skipped.
 */
export function botForCode(code: string, takenBotIds: readonly string[]): Bot | undefined {
  const start = Math.floor(seeded(`friend:${code}`)() * BOTS.length);
  for (let i = 0; i < BOTS.length; i++) {
    const bot = BOTS[(start + i) % BOTS.length];
    if (!takenBotIds.includes(bot.id)) return bot;
  }
  return undefined;
}

/** The next demo friend for the demo control: the built-in friends first, then anyone. */
export function nextDemoFriend(takenBotIds: readonly string[]): Bot | undefined {
  return [...BOTS.filter((b) => b.friend), ...BOTS].find((b) => !takenBotIds.includes(b.id));
}
