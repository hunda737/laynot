/** Rewarded ads a player can watch per day (plan: start at about 5). */
export const AD_DAILY_CAP = 5;

export const HINT_COST = { fifty: 30, skip: 50 } as const;
export type HintKind = keyof typeof HINT_COST;

export const TOPIC_ROUND_SIZE = 5;
/** Questions in a Live round, which the server deals. Must match `play.RoundSize` in the backend. */
export const LIVE_ROUND_SIZE = 10;

/** Most recent missed questions kept for review. */
export const MISSED_CAP = 30;

export const STARTING_COINS = 50;

/** Most reward keys remembered. Older ones are dropped, newest first. */
export const REWARD_KEYS_CAP = 500;

export type RewardKind = 'referral' | 'duel' | 'room' | 'league';

/** The idempotency key for a reward, so the same event can never pay twice. */
export function rewardKey(kind: RewardKind, ...parts: string[]): string {
  return [kind, ...parts].join(':');
}

/**
 * One place where social rewards are paid. A key pays once: a second call with the
 * same key does nothing. Today the coins are added on the phone; a server wallet
 * replaces this later and keeps the same keys as its idempotency keys.
 */
export function applyReward(
  paid: readonly string[],
  key: string,
  amount: number,
  cap = REWARD_KEYS_CAP,
): { paid: string[]; coins: number } {
  if (amount <= 0 || paid.includes(key)) return { paid: [...paid], coins: 0 };
  return { paid: [key, ...paid].slice(0, cap), coins: amount };
}

/** Pick two wrong choices (indexes 1..3) to hide for a 50/50 hint. */
export function fiftyFifty(rand: () => number = Math.random): number[] {
  const wrong = [1, 2, 3];
  const keep = wrong[Math.floor(rand() * wrong.length)];
  return wrong.filter((i) => i !== keep);
}

/** Newest first, no duplicates, capped. */
export function mergeMissed(current: readonly string[], added: readonly string[], cap = MISSED_CAP): string[] {
  const out = [...added.filter((id, i) => added.indexOf(id) === i)];
  for (const id of current) if (!out.includes(id)) out.push(id);
  return out.slice(0, cap);
}
