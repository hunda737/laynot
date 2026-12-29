import { BOTS, type Bot } from '@/data/players';
import { QUESTION_BY_ID, QUESTIONS } from '@/data/questions';
import type { RoomQuestion } from '@/services/api/contracts';
import type { DayKey } from './clock';
import { dailyIds, type PlayableQuestion } from './daily';
import { rampedPick, scaleRamp } from './difficulty';
import { pickN, seeded, shuffle } from './rng';
import { QUESTION_TIME_MS, scoreAnswer } from './scoring';

/**
 * The Live Room rules, as pure functions. The room server is the referee: it picks the
 * questions, runs the phase clock, scores answers and ranks the room. Today the server is an
 * in-process fake (services/api/local/roomServer.ts) that uses these helpers as its engine, so
 * the rules live in one place. A real server must reproduce them (docs/social-api-contract.md §4).
 */
export const LIVE_SIZE = 7;
export const LIVE_TIME_MS = QUESTION_TIME_MS;
export const REVEAL_MS = 3000;
export const LIVE_COINS_PER_CORRECT = 5;
export const LIVE_WIN_BONUS = 25;

/** Most players in one room, the host included. */
export const LIVE_MAX_PLAYERS = 200;
/** Players needed before the host can start. */
export const LIVE_MIN_PLAYERS = 2;
/** How long a finished room stays open, so a dropped player can still reconnect and see the result. */
export const FINAL_LINGER_MS = 120_000;
/** A lobby nobody starts closes after this long. */
export const LOBBY_IDLE_MS = 30 * 60_000;
/** How much earlier than the server saw it a phone may claim to have answered (network delay). */
export const LATENCY_ALLOWANCE_MS = 3000;
/**
 * How long after a question's time the server waits for a missing answer. The phone's timer still ends at
 * `LIVE_TIME_MS`: only an answer tapped by then counts, and nothing is revealed until the wait is over.
 */
export const LATE_ANSWER_MS = 2000;

/** The start countdowns the app offers the host, and the range the server takes. In seconds. */
export const COUNTDOWN_CHOICES = [30, 60, 120, 300] as const;
export const MIN_COUNTDOWN = 10;
export const MAX_COUNTDOWN = 600;

export type RoomMode = 'host' | 'join';

export interface RoomPlayer {
  bot: Bot;
  /** Milliseconds after the lobby opens. */
  joinAtMs: number;
}

/** The demo room a code stands for: who joins, the questions, when a bot host starts. */
export interface LiveRoom {
  code: string;
  mode: RoomMode;
  /** The demo player hosting a room you joined; null when you host. */
  host: Bot | null;
  players: RoomPlayer[];
  /** When a demo host starts the game on its own, after the lobby opens. */
  autoStartMs: number | null;
  questions: PlayableQuestion[];
}

export function isRoomCode(code: string): boolean {
  return /^\d{4}$/.test(code);
}

export function liveRoom(code: string, mode: RoomMode, today: DayKey): LiveRoom {
  const rand = seeded(`live:${code}:${mode}`);
  const count = 3 + Math.floor(rand() * 5); // 3 to 7 demo players
  const bots = pickN(BOTS, count, rand);
  let t = 0;
  const players = bots.map((bot, i) => {
    // A joined room's host is there from the start.
    t += mode === 'join' && i === 0 ? 0 : 700 + Math.floor(rand() * 1800);
    return { bot, joinAtMs: t };
  });
  const banned = dailyIds(today);
  const pool = QUESTIONS.filter((q) => !banned.has(q.id));
  const questions = rampedPick(pool, scaleRamp(LIVE_SIZE), rand).map((question) => ({
    question,
    order: shuffle([0, 1, 2, 3], rand),
  }));
  return {
    code,
    mode,
    host: mode === 'join' ? bots[0] : null,
    players,
    autoStartMs: mode === 'join' ? t + 2500 : null,
    questions,
  };
}

/**
 * A snapshot's question, ready to play. A real server sends the content, which may be a question this app was
 * not built with; the on-phone room sends only the id of one in the shared bank.
 */
export function playable(q: RoomQuestion): PlayableQuestion | null {
  const { id, category, difficulty, text, choices, fact, picture } = q;
  const question = category && difficulty && text && choices && fact ? { id, category, difficulty, text, choices, fact, ...(picture ? { picture } : {}) } : QUESTION_BY_ID[id];
  return question ? { question, order: [...q.order] } : null;
}

export interface LiveAnswer {
  /** Index into the question's choices (0 is right), or null on timeout. */
  pick: number | null;
  /**
   * Milliseconds after the question appeared that the server received the answer. This is what
   * ends a question early. The speed bonus is scored from `answerMs`, which may be a bit earlier.
   */
  atMs: number;
  points: number;
}

const LEVEL_SHIFT = { easy: 0.12, medium: 0, hard: -0.18 } as const;

/** How a demo player answers a question in this room. Answers come in within 9 seconds. */
export function botLiveAnswer(room: LiveRoom, bot: Bot, index: number): LiveAnswer {
  const rand = seeded(`live:${room.code}:${bot.id}:${index}`);
  const q = room.questions[index].question;
  if (rand() < 0.06) return { pick: null, atMs: LIVE_TIME_MS + LATE_ANSWER_MS, points: 0 }; // never answers: the room waits
  const right = rand() < bot.skill + LEVEL_SHIFT[q.difficulty];
  // Players who know it answer faster.
  const atMs = Math.round((right ? 1500 : 3000) + rand() * (right ? 5500 : 6000));
  const pick = right ? 0 : 1 + Math.floor(rand() * 3);
  return { pick, atMs, points: scoreAnswer(right, atMs) };
}

/** Players in the game: the ones who had joined when it started. */
export function playersAt(room: LiveRoom, msSinceLobby: number): RoomPlayer[] {
  return room.players.filter((p) => p.joinAtMs <= msSinceLobby);
}

/**
 * The time to score an answer with. A phone reports how long it took (`clientMs`), but a
 * modified client could claim 0 ms. So the server only trusts it within `LATENCY_ALLOWANCE_MS`
 * before the moment it received the answer, and never later than that moment.
 */
export function answerMs(clientMs: number, serverElapsedMs: number): number {
  const hi = Math.min(Math.max(serverElapsedMs, 0), LIVE_TIME_MS);
  const lo = Math.max(0, hi - LATENCY_ALLOWANCE_MS);
  if (!Number.isFinite(clientMs)) return hi;
  return Math.min(Math.max(clientMs, lo), hi);
}

/** One player's answers, in question order, as the server holds them. */
export interface PlayerAnswers {
  id: string;
  name: string;
  answers: (LiveAnswer | undefined)[];
}

export type LivePhase =
  | { kind: 'question' | 'reveal'; index: number; start: number; end: number }
  | { kind: 'final'; start: number };

/**
 * Where the game is at `now`, worked out from the start time and the answers received so far.
 * A question closes when every player has answered, or `LATE_ANSWER_MS` after its time if someone has not.
 * Its `end` is what the phones count down to, so it never includes that wait. The reveal
 * then shows for a fixed time. Nobody can skip it: it belongs to the whole room. The ranking comes once, at the end.
 */
export function livePhase(total: number, startAt: number, players: readonly PlayerAnswers[], now: number): LivePhase {
  let t = startAt;
  for (let i = 0; i < total; i++) {
    const everyone = players.length > 0 && players.every((p) => p.answers[i]);
    const longest = LIVE_TIME_MS + LATE_ANSWER_MS;
    const qEnd = t + (everyone ? Math.min(longest, Math.max(...players.map((p) => p.answers[i]!.atMs))) : longest);
    if (now < qEnd) return { kind: 'question', index: i, start: t, end: Math.min(qEnd, t + LIVE_TIME_MS) };
    const rEnd = qEnd + REVEAL_MS;
    if (now < rEnd) return { kind: 'reveal', index: i, start: qEnd, end: rEnd };
    t = rEnd;
  }
  return { kind: 'final', start: t };
}

/** A row of the room's standings. The client marks its own row by comparing `id` with the snapshot's `you`. */
export interface RoomStanding {
  id: string;
  name: string;
  score: number;
  correct: number;
  rank: number;
}

/** Equal scores share a rank; ties are listed by name, then id, so every phone and the server agree. */
function rankRows(rows: Omit<RoomStanding, 'rank'>[]): RoomStanding[] {
  const sorted = [...rows].sort((a, b) => b.score - a.score || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  let rank = 0;
  return sorted.map((r, i) => {
    if (i === 0 || r.score !== sorted[i - 1].score) rank = i + 1;
    return { ...r, rank };
  });
}

/** The room's ranking after question `upTo` (0-based). */
export function liveStandings(players: readonly PlayerAnswers[], upTo: number): RoomStanding[] {
  return rankRows(
    players.map((p) => {
      const played = p.answers.slice(0, upTo + 1);
      return {
        id: p.id,
        name: p.name,
        score: played.reduce((s, a) => s + (a?.points ?? 0), 0),
        correct: played.filter((a) => a?.pick === 0).length,
      };
    }),
  );
}

/** Share of the room who picked each choice (percent, indexes into the question's choices), for the reveal bars. */
export function roomPicks(players: readonly PlayerAnswers[], index: number): number[] {
  const counts = [0, 0, 0, 0];
  for (const p of players) {
    const pick = p.answers[index]?.pick;
    if (pick !== null && pick !== undefined && pick >= 0 && pick < 4) counts[pick]++;
  }
  const total = Math.max(players.length, 1);
  return counts.map((c) => Math.round((100 * c) / total));
}

export function liveCoins(correct: number, rank: number): number {
  return correct * LIVE_COINS_PER_CORRECT + (rank === 1 ? LIVE_WIN_BONUS : 0);
}
