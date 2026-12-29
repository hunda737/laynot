import { BOTS } from '@/data/players';
import { translate } from '@/i18n';
import { dayKey } from '@/lib/clock';
import { rewardKey } from '@/lib/economy';
import {
  applyDuelCode,
  botById,
  decodeDuel,
  duelQuestions,
  DUEL_COINS,
  DUEL_EXPIRY_MS,
  duelStatus,
  encodeDuel,
  incomingNow,
  newDuel,
  outcome,
  theirAnswers,
  botDuelAnswers,
  type Duel,
  type DuelAnswer,
} from '@/lib/duel';
import { scoreAnswer } from '@/lib/scoring';
import { nowTs, todayKey, useGame } from '@/store/useGameStore';
import { useSocial } from '@/store/useSocialStore';
import { ApiError, type ApiDuel, type DuelOpponent, type DuelsApi, type DuelShare, type JoinDuelResult } from '../contracts';

/** The demo players standing in for this player's friends. Challenges only come from, and go to, these. */
function friendBots() {
  const ids = new Set(useSocial.getState().friends.map((f) => f.botId));
  return BOTS.filter((b) => ids.has(b.id));
}

function opponentOf(duel: Duel): DuelOpponent {
  const o = duel.opponent;
  if (o.kind === 'open') return { kind: 'open' };
  if (o.kind === 'code') return { kind: 'player', name: o.name };
  const friend = useSocial.getState().friends.find((f) => f.botId === o.botId);
  return { kind: 'friend', id: friend?.id ?? o.botId, name: botById(o.botId)?.name ?? '?' };
}

/** What to share. In the fake the answers travel inside the code, so a code exists only once you have played. */
function shareOf(duel: Duel): DuelShare | null {
  if (!duel.mine) return null;
  const game = useGame.getState();
  const name = game.profile?.name ?? translate(game.language, 'duel.someone');
  if (duel.role === 'challenger' && duel.opponent.kind !== 'bot') return { kind: 'challenge', code: encodeDuel(duel, duel.mine, name, 'challenge') };
  if (duel.role === 'challenged' && duel.opponent.kind === 'code') return { kind: 'reply', code: encodeDuel(duel, duel.mine, name, 'reply') };
  return null;
}

function toApi(duel: Duel, now: number): ApiDuel {
  const fast = useGame.getState().fastFriends;
  // The server shows the opponent's answers only to a player who has already played.
  const theirs = duel.mine ? theirAnswers(duel, now, fast) : undefined;
  return {
    id: duel.id,
    questions: duel.questions,
    category: duel.category,
    level: duel.level,
    role: duel.role,
    opponent: opponentOf(duel),
    status: duelStatus(duel, now, fast),
    createdAt: duel.createdAt,
    updatedAt: duel.mineAt ?? duel.createdAt,
    expiresAt: duel.createdAt + DUEL_EXPIRY_MS,
    mine: duel.mine,
    theirs,
    claimed: !!duel.claimed,
    coins: duel.claimed && duel.mine && theirs ? DUEL_COINS[outcome(duel.mine, theirs)] : 0,
    share: shareOf(duel),
  };
}

/** Every duel the player has, plus today's incoming challenges from friends that they have not touched yet. */
function allDuels(now: number): Duel[] {
  const stored = useGame.getState().duels;
  const ids = new Set(stored.map((d) => d.id));
  const incoming = incomingNow(dayKey(now), now, friendBots()).filter((d) => !ids.has(d.id));
  return [...incoming, ...stored];
}

function find(id: string, now: number): Duel {
  const duel = allDuels(now).find((d) => d.id === id);
  if (!duel) throw new ApiError(404, 'duel_not_found', 'That duel does not exist.');
  return duel;
}

/**
 * The duels server, played by the phone. It picks the questions, scores the turns, hides
 * the opponent's answers until you have played, decides the outcome and pays once. Friends
 * reply as demo players; real friends on other phones need a server.
 */
export const localDuels: DuelsApi = {
  async list() {
    const now = nowTs();
    return allDuels(now)
      .map((d) => toApi(d, now))
      .filter((d) => d.status !== 'expired')
      .sort((a, b) => b.updatedAt - a.updatedAt);
  },

  async questions(id) {
    return duelQuestions(find(id, nowTs())).map((pq) => pq.question);
  },

  async create({ category, level, opponent }) {
    const now = nowTs();
    let who: Duel['opponent'];
    if ('open' in opponent) who = { kind: 'open' };
    else {
      const friend = useSocial.getState().friends.find((f) => f.id === opponent.friendId);
      if (!friend) throw new ApiError(404, 'unknown_friend', 'That friend is not on your list.');
      who = { kind: 'bot', botId: friend.botId };
    }
    const duel = newDuel({ category, level, opponent: who, today: todayKey(), now });
    useGame.setState((s) => ({ duels: [duel, ...s.duels] }));
    return toApi(duel, now);
  },

  async join(invite) {
    const now = nowTs();
    const code = decodeDuel(invite);
    if (!code) return { ok: false, reason: 'bad_invite' };
    const { duels, result, id } = applyDuelCode(useGame.getState().duels, code, now);
    if (result === 'own') return { ok: false, reason: 'own' };
    if (result === 'already') return { ok: false, reason: 'already' };
    if (result === 'unknownReply') return { ok: false, reason: 'not_found' };
    useGame.setState({ duels });
    const duel = duels.find((d) => d.id === id)!;
    return { ok: true, duel: toApi(duel, now) } satisfies JoinDuelResult;
  },

  async submitTurn(id, answers) {
    const now = nowTs();
    const duel = find(id, now);
    if (duel.mine) throw new ApiError(409, 'already_played', 'You already played this duel.');
    if (duelStatus(duel, now, useGame.getState().fastFriends) === 'expired') throw new ApiError(410, 'duel_expired', 'This challenge has expired.');
    if (answers.length !== duel.questions.length) throw new ApiError(400, 'bad_turn', 'Answer every question.');
    // In the question bank the first choice is the right one, so a pick of 0 is correct.
    const scored: DuelAnswer[] = answers.map((a) => {
      if (a.pick === null) return { mark: 'timeout', points: 0, pick: null };
      const correct = a.pick === 0;
      return { mark: correct ? 'correct' : 'wrong', points: scoreAnswer(correct, a.ms), pick: a.pick };
    });
    return toApi(useGame.getState().finishDuelTurn(duel, scored), nowTs());
  },

  async claim(id) {
    const now = nowTs();
    const duel = find(id, now);
    const theirs = duel.mine ? theirAnswers(duel, now, useGame.getState().fastFriends) : undefined;
    if (!duel.mine || !theirs) throw new ApiError(409, 'not_finished', 'This duel is not finished yet.');
    if (!duel.claimed) {
      const game = useGame.getState();
      game.grantReward(rewardKey('duel', duel.id), DUEL_COINS[outcome(duel.mine, theirs)]);
      useGame.setState((s) => ({ duels: s.duels.map((d) => (d.id === duel.id ? { ...d, theirs, claimed: true } : d)) }));
    }
    return toApi(useGame.getState().duels.find((d) => d.id === id) ?? duel, now);
  },
};

// ---------- Demo controls ----------

/** A friend challenges the player now. Returns their name, or null when the player has no friend to do it. */
export function demoIncomingDuel(): string | null {
  const bots = friendBots();
  if (bots.length === 0) return null;
  const waiting = new Set(useGame.getState().duels.filter((d) => d.role === 'challenged' && !d.mine).map((d) => (d.opponent.kind === 'bot' ? d.opponent.botId : '')));
  const bot = bots.find((b) => !waiting.has(b.id)) ?? bots[0];
  const base = newDuel({ category: 'mixed', level: 'mixed', opponent: { kind: 'bot', botId: bot.id }, today: todayKey(), now: nowTs() });
  const duel: Duel = { ...base, role: 'challenged', theirs: botDuelAnswers(base, bot) };
  useGame.setState((s) => ({ duels: [duel, ...s.duels] }));
  return bot.name;
}
