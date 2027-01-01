/**
 * Calls to the server for the core game (Live mode only): the wallet today; the Daily
 * Challenge, Topic Play, Games, boards and prizes are added beside it. Every call goes
 * through `request`, which signs it and refreshes an expired token.
 */
import type {
  DailyAnswerResult,
  DailyBoardView,
  DailyNext,
  DailyState,
  DoubleResult,
  GamePracticeEnd,
  GamePracticeStart,
  GameResultReply,
  GameSpendResult,
  GamesState,
  HintFifty,
  MyPrize,
  PrizesLastWeek,
  PrizesNow,
  ReportReason,
  RoundAnswerResult,
  RoundView,
  TopicStatView,
  WalletView,
  WeeklyBoardView,
} from './contracts';
import { request } from './http';

/** A fresh idempotency key. The server treats a repeated one as a retry of the same action, so it never pays twice. */
export function newRequestId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export const fetchWallet = (): Promise<WalletView> => request<WalletView>('GET', '/v1/wallet');

export const claimAdLife = (): Promise<WalletView> =>
  request<WalletView>('POST', '/v1/wallet/ad-reward', { body: { requestId: newRequestId() } });

export const claimSponsoredRefill = (): Promise<WalletView> => request<WalletView>('POST', '/v1/wallet/sponsored-refill');

// ---------- Daily Challenge ----------

export const fetchDaily = (): Promise<DailyState> => request<DailyState>('GET', '/v1/daily');

/** Serve the next question and start its clock. Serves the waiting one again if it is unanswered. */
export const nextDaily = (): Promise<DailyNext> => request<DailyNext>('POST', '/v1/daily/next');

/** `pick` is the position in the order the question was served, or null for a timeout. */
export const answerDaily = (idx: number, pick: number | null, clientMs: number): Promise<DailyAnswerResult> =>
  request<DailyAnswerResult>('POST', '/v1/daily/answer', { body: { idx, pick, clientMs } });

// ---------- Leaderboards ----------

export const fetchDailyBoard = (day?: string): Promise<DailyBoardView> =>
  request<DailyBoardView>('GET', '/v1/daily/leaderboard', { query: { day } });

export const fetchWeeklyBoard = (week?: string): Promise<WeeklyBoardView> =>
  request<WeeklyBoardView>('GET', '/v1/weekly/leaderboard', { query: { week } });

// ---------- Topic Play ----------

export const fetchTopics = async (): Promise<TopicStatView[]> => (await request<{ topics: TopicStatView[] }>('GET', '/v1/topics')).topics;

/** `mode` is auto | easy | medium | hard. Fails with `no_lives` (details.nextLifeAt), `category_rest` or `category_unavailable`. */
export const startRound = (category: string, mode: string): Promise<RoundView> =>
  request<RoundView>('POST', `/v1/topics/${encodeURIComponent(category)}/rounds`, { body: { mode } });

export const answerRound = (roundId: number, idx: number, pick: number | null, requestId: string): Promise<RoundAnswerResult> =>
  request<RoundAnswerResult>('POST', `/v1/rounds/${roundId}/answer`, { body: { idx, pick, requestId } });

/** 50/50 hides two wrong choices (30 coins). */
export const hintFifty = (roundId: number): Promise<HintFifty> =>
  request<HintFifty>('POST', `/v1/rounds/${roundId}/hint`, { body: { type: 'fifty', requestId: newRequestId() } });

/** Skip moves past the question without losing a life (50 coins). Answers like an answer, with mark `skipped`. */
export const hintSkip = (roundId: number): Promise<RoundAnswerResult> =>
  request<RoundAnswerResult>('POST', `/v1/rounds/${roundId}/hint`, { body: { type: 'skip', requestId: newRequestId() } });

/** Pay a finished round's coins a second time, after a rewarded ad. */
export const doubleRound = (roundId: number): Promise<DoubleResult> =>
  request<DoubleResult>('POST', `/v1/rounds/${roundId}/double`, { body: { requestId: newRequestId() } });

// ---------- Question reports ----------

/** Fails with `already_reported` while this player's earlier report is still open. `note` is at most 500 characters. */
export const reportQuestion = (questionId: string, reason: ReportReason, note: string): Promise<{ reported: boolean }> =>
  request<{ reported: boolean }>('POST', `/v1/questions/${encodeURIComponent(questionId)}/report`, { body: { reason, note } });

// ---------- Prizes ----------

export const fetchPrizes = (): Promise<PrizesNow> => request<PrizesNow>('GET', '/v1/prizes');
export const fetchPrizesLastWeek = (): Promise<PrizesLastWeek> => request<PrizesLastWeek>('GET', '/v1/prizes/last-week');

/** Give the number a won prize is paid to. `phone` is nine digits after +251 (or any Ethiopian format). */
export const claimPrize = (id: number, phone: string): Promise<MyPrize> => request<MyPrize>('POST', `/v1/prizes/${id}/claim`, { body: { phone } });

// ---------- Mini-games ----------

export const fetchGames = (): Promise<GamesState> => request<GamesState>('GET', '/v1/games');

export const spendInGame = (game: string, kind: string): Promise<GameSpendResult> =>
  request<GameSpendResult>('POST', `/v1/games/${game}/spend`, { body: { kind, requestId: newRequestId() } });

/** The server decides the day, so a game started before midnight counts for the new day. Only the first result of a day counts. */
export const postGameResult = (game: string, points: number, solved: boolean, requestId: string): Promise<GameResultReply> =>
  request<GameResultReply>('POST', `/v1/games/${game}/result`, { body: { points, solved, requestId } });

/** Stakes one life up front. Fails with `no_lives`. */
export const startPractice = (game: string): Promise<GamePracticeStart> =>
  request<GamePracticeStart>('POST', `/v1/games/${game}/practice`, { body: { requestId: newRequestId() } });

export const endPractice = (game: string, id: number, won: boolean): Promise<GamePracticeEnd> =>
  request<GamePracticeEnd>('POST', `/v1/games/${game}/practice/${id}/result`, { body: { won } });
