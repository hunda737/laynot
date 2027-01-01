/**
 * The API the app expects for the social features. Every shape here is also written up in
 * docs/social-api-contract.md, which is the hand-off for the backend. The app talks to
 * these interfaces only; `getApi()` decides whether the answer comes from the phone's own
 * fake (no server configured) or from the real server.
 */

import type { Question } from '@/data/questions';
import type { LevelChoice } from '@/lib/difficulty';
import type { DuelAnswer, DuelCategory, DuelStatus } from '@/lib/duel';

/** The server's error envelope: `{ error: { code, message } }`. */
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

// ---------- Referrals ----------

export interface ReferralConfig {
  enabled: boolean;
  /** Coins the player who shared the link earns when the friend qualifies. */
  referrerCoins: number;
  /** Coins the friend earns when they qualify. */
  refereeCoins: number;
  /** Most rewards one referrer can earn in a day and in total. */
  dailyCap: number;
  lifetimeCap: number;
}

/** pending: signed up, no Daily played yet. qualified: played their first Daily. rewarded: coins paid. */
export type ReferralStatus = 'pending' | 'qualified' | 'rewarded';

export interface Invitee {
  id: string;
  name: string;
  status: ReferralStatus;
  /** Epoch ms the friend joined through the link. */
  joinedAt: number;
  /** Epoch ms the referrer was paid for this friend. Set only once status is rewarded. */
  rewardedAt?: number;
}

export interface ReferralSummary {
  /** The player's own code, shared in links. */
  code: string;
  invited: number;
  qualified: number;
  coinsEarned: number;
  /** Rewards still available today and in total, after the caps. */
  leftToday: number;
  leftTotal: number;
  invitees: Invitee[];
  /** The code of whoever invited this player, if any. */
  referredBy: string | null;
}

export type ClaimResult =
  | { ok: true }
  | { ok: false; reason: 'self' | 'already' | 'unknown_code' | 'disabled' | 'capped' | 'not_new' };

export interface ReferralsApi {
  getConfig(): Promise<ReferralConfig>;
  getSummary(): Promise<ReferralSummary>;
  /** Attach this player to the referrer who owns `code`. Once per player. */
  claim(code: string): Promise<ClaimResult>;
  /**
   * Tell the server this player has finished their first Daily Challenge. The real server
   * works this out itself from the Daily record, so the call is only a hint to refresh.
   * Returns the coins the player earned as the friend, or 0.
   */
  reportQualified(): Promise<{ coins: number }>;
}

// ---------- Friends ----------

export interface Friend {
  /** The friend's code, which is also how they are removed. */
  id: string;
  name: string;
  city: string;
}

export interface FriendsSummary {
  /** The player's own friend code. It is the same as the referral code. */
  code: string;
  friends: Friend[];
}

export type AddFriendResult =
  | { ok: true; friend: Friend }
  | { ok: false; reason: 'bad_code' | 'unknown_code' | 'self' | 'already' | 'full' };

export interface FriendsApi {
  getMine(): Promise<FriendsSummary>;
  /** Friendship is mutual: the other player sees you on their list too. */
  add(code: string): Promise<AddFriendResult>;
  remove(id: string): Promise<void>;
}

// ---------- Leagues ----------

export interface League {
  id: string;
  name: string;
  /** What gets shared to invite someone. The app never reads inside it. */
  invite: string;
  /** True when this player created the league and can remove members. */
  owner: boolean;
  /** Members including this player. */
  memberCount: number;
  /** Epoch ms this player joined. */
  joinedAt: number;
}

export interface LeagueMember {
  id: string;
  name: string;
  city: string;
  you: boolean;
  owner: boolean;
}

export interface LeagueDetail {
  league: League;
  members: LeagueMember[];
}

export type JoinLeagueResult =
  | { ok: true; league: League; already: boolean }
  | { ok: false; reason: 'bad_invite' | 'not_found' | 'full' | 'closed' };

/** week: Monday to now. today: today only. lastWeek: the last full week, used for the crown. */
export type BoardPeriod = 'week' | 'today' | 'lastWeek';

/** The weekly leaderboard's entry, plus an id and a city. `me` marks the caller's own row. */
export interface BoardRow {
  id: string;
  name: string;
  city: string;
  score: number;
  daysPlayed: number;
  rank: number;
  me: boolean;
}

export interface LeaguesApi {
  list(): Promise<League[]>;
  create(name: string): Promise<League>;
  join(invite: string): Promise<JoinLeagueResult>;
  get(id: string): Promise<LeagueDetail | null>;
  leave(id: string): Promise<void>;
  /** Owner only. */
  removeMember(id: string, memberId: string): Promise<void>;
  /** The league's board, ranked like the weekly leaderboard but only for its members. `friends` is the Friends league. */
  board(id: string, period: BoardPeriod): Promise<BoardRow[]>;
}

// ---------- Duels ----------

export type DuelOpponent =
  /** One of the player's friends. `id` is the friend's id from the Friends API. */
  | { kind: 'friend'; id: string; name: string }
  /** Someone who accepted an open challenge. */
  | { kind: 'player'; name: string }
  /** An open challenge nobody has accepted yet. */
  | { kind: 'open' };

/** What to share to invite someone into a duel. The app never reads inside `code`. */
export interface DuelShare {
  /** `reply` exists only in the on-phone fake, where answers travel inside codes. */
  kind: 'challenge' | 'reply';
  code: string;
}

/** A duel as the calling player sees it. */
export interface ApiDuel {
  id: string;
  /** Ids from the shared question bank, in play order. The server picks them. */
  questions: string[];
  category: DuelCategory;
  level: LevelChoice;
  role: 'challenger' | 'challenged';
  opponent: DuelOpponent;
  status: DuelStatus;
  createdAt: number;
  /** When the caller last played it, else when it was created (epoch ms). Lists are sorted by this. */
  updatedAt: number;
  /** An unanswered challenge disappears at this time (epoch ms). */
  expiresAt: number;
  mine?: DuelAnswer[];
  /**
   * The opponent's scored answers. Sent only once the caller has played, so nobody can
   * learn answers by reading a duel they have not played yet.
   */
  theirs?: DuelAnswer[];
  /** True once the coins for the finished duel have been paid. */
  claimed: boolean;
  /** Coins this duel paid the caller. Zero until claimed. */
  coins: number;
  share: DuelShare | null;
}

/** One answer as played: the question's choice index the player picked (null on a timeout) and the time taken. */
export interface TurnAnswer {
  pick: number | null;
  ms: number;
}

export type DuelOpponentInput = { friendId: string } | { open: true };

export type JoinDuelResult =
  | { ok: true; duel: ApiDuel }
  | { ok: false; reason: 'bad_invite' | 'own' | 'already' | 'not_found' | 'taken' | 'expired' };

export interface DuelsApi {
  /** The caller's duels, newest activity first. Expired ones are left out. */
  list(): Promise<ApiDuel[]>;
  /** The content of the duel's five questions, as they were when it was made. For its two players only. */
  questions(id: string): Promise<Question[]>;
  create(input: { category: DuelCategory; level: LevelChoice; opponent: DuelOpponentInput }): Promise<ApiDuel>;
  /** Accept an open challenge, or (fake only) enter a pasted duel code. */
  join(invite: string): Promise<JoinDuelResult>;
  /** Play your five questions. The server scores them, so the app only reports picks and times. */
  submitTurn(id: string, answers: TurnAnswer[]): Promise<ApiDuel>;
  /** Pay the coins for a finished duel, once. Safe to call again. */
  claim(id: string): Promise<ApiDuel>;
}

// ---------- Live Room ----------

export type RoomPhase = 'lobby' | 'question' | 'reveal' | 'final';

/** What a room plays: pools (staff only) or a category. Neither means the active pool, else anything. One pool is `poolId`, several are `poolIds`. */
export interface RoomTopic {
  poolId?: number;
  poolIds?: number[];
  category?: string;
}

/** An admin's choices for a new room. Left out, the server decides. */
export interface RoomChoice extends RoomTopic {
  maxPlayers?: number;
  questions?: number;
}

/** How many different questions some pools hold together, and how many this round has not played. */
export interface PoolCount {
  total: number;
  left: number;
}

/** Whether this player may open a room, and what an admin can choose from. */
export interface RoomOptions {
  canCreate: boolean;
  canChoose: boolean;
  minPlayers: number;
  /** The largest room that can be opened. */
  maxPlayers: number;
  /** Questions in a game unless the host chooses: a topic with fewer usable ones is filled up with general questions. */
  questions: number;
  /** The range the host may choose from. An older server leaves these out, and then takes no number. */
  minQuestions?: number;
  maxQuestions?: number;
  /** An older server leaves out `total` and `left`. */
  pools: ({ id: number; name: string; active: boolean; usable: number } & Partial<PoolCount>)[];
  categories: { id: string; name: { en: string; am: string }; usable: number }[];
}

/** One question of a room's game: the display order chosen by the server and, from a real server, its content. */
export interface RoomQuestion {
  id: string;
  order: number[];
  category?: Question['category'];
  difficulty?: Question['difficulty'];
  text?: Question['text'];
  choices?: Question['choices'];
  fact?: Question['fact'];
  picture?: string;
}

/** What anyone can learn about a room from its code, before joining. */
export interface RoomInfo {
  /** The 4-digit code the server issued. Codes are reused after a room closes, so use `gameId` to tell games apart. */
  code: string;
  hostName: string;
  players: number;
  maxPlayers: number;
  phase: RoomPhase;
}

export type RoomLookup =
  | { ok: true; room: RoomInfo }
  /** `started`: the game is under way and this player is not in it. `closed`: it has finished or was closed. */
  | { ok: false; reason: 'not_found' | 'full' | 'started' | 'closed' };

/** The run of games behind the event link, as this player sees it. */
export interface EventStatus {
  on: boolean;
  /** The current room, until it closes. */
  room: RoomInfo | null;
  /** This player can go in now, or is already in. */
  canJoin: boolean;
}

export interface RoomPlayerView {
  id: string;
  name: string;
  host: boolean;
  /** False while a player's connection is down. They keep their place and can resume. */
  connected: boolean;
  /** Has answered the current question. Never says what they picked. */
  answered: boolean;
}

/** One row of the room's standings. Your own row is the one whose `id` is the snapshot's `you`. */
export interface RoomStandingRow {
  id: string;
  name: string;
  score: number;
  correct: number;
  rank: number;
}

/** The server's full view of the room for one player. Sent on join, on resume, and on every change. */
export interface RoomSnapshot {
  type: 'state';
  code: string;
  /** Unique per game. Use it, not `code`, as the idempotency key for coins. */
  gameId: string;
  /** The receiving player's id. */
  you: string;
  hostId: string;
  maxPlayers: number;
  phase: RoomPhase;
  /** The current question, 0-based. -1 in the lobby. */
  index: number;
  total: number;
  /** The current question. Null in the lobby and at the end. */
  question: RoomQuestion | null;
  /** What the host chose, if anything. Only the host is told which pool. */
  topic?: RoomTopic;
  /** When the current phase began and when it ends, on the server's clock (epoch ms). `endsAtServer` is null in the lobby and at the end. */
  startedAtServer: number;
  endsAtServer: number | null;
  /**
   * When the lobby's countdown starts the game, on the server's clock. Null when none is set. An older server
   * leaves it out, and then doesn't know `countdown` or `ping` either.
   */
  startsAtServer?: number | null;
  /** The server's clock when this snapshot was made. The phone works out its offset from this. */
  serverNow: number;
  players: RoomPlayerView[];
  /**
   * The receiver's own answers so far, one entry per question started. `null`: not answered yet.
   * For the question in progress `points` stays null until the reveal.
   */
  yours: ({ pick: number | null; points: number | null } | null)[];
  /** The final ranking. Present in `final` only. */
  standings: RoomStandingRow[] | null;
  /** Percent of the room who picked each choice. Present in `reveal` only. */
  picks: number[] | null;
  /** Coins this game paid the receiver. Present in `final` only. */
  coins: number | null;
}

export type ClientMessage =
  /** First message on every connection, and again after a reconnect. */
  | { type: 'join'; token?: string; name?: string; compact?: boolean; roster?: boolean; instance?: string }
  /** Host only, lobby only: start by itself in this many seconds (10 to 600). 0 cancels. */
  | { type: 'countdown'; seconds: number }
  /** Answered with `pong`, to measure the connection. */
  | { type: 'ping'; id: number }
  /** Host only, from the lobby, with at least 2 players. */
  | { type: 'start' }
  | { type: 'answer'; index: number; pick: number; clientMs: number }
  /** Host only, lobby only. */
  | { type: 'kick'; playerId: string }
  | { type: 'leave' };

export type RoomErrorCode =
  | 'room_not_found'
  | 'room_full'
  | 'room_started'
  | 'kicked'
  | 'not_host'
  | 'need_players'
  | 'bad_answer'
  | 'already_answered'
  | 'too_late'
  | 'bad_message'
  /** The access token was turned down. The server hangs up; the app may try again with a new one. */
  | 'unauthorized';

/** `replaced` goes to one connection only: the same player joined on another phone, and the room stays open. */
export type RoomClosedReason = 'host_left' | 'admin' | 'expired' | 'replaced';

export type ServerMessage =
  | RoomSnapshot
  /** Who has answered question `index`, sent instead of a whole snapshot to a client that joined with `compact`. */
  | { type: 'answered'; index: number; ids: string[] }
  /** The players who joined, changed or left, instead of a whole snapshot, to a client that joined with `roster`. Apply `left` first. */
  | { type: 'players'; set: RoomPlayerView[]; left: string[] }
  /** The start countdown was set, or cancelled (null). Also only with `roster`. */
  | { type: 'countdown'; startsAtServer: number | null; serverNow: number }
  | { type: 'pong'; id: number; serverNow: number }
  | { type: 'error'; code: RoomErrorCode; message: string }
  | { type: 'closed'; reason: RoomClosedReason }
  | { type: 'kicked'; by: 'host' | 'admin' };

export interface RoomListener {
  onOpen?(): void;
  onMessage(message: ServerMessage): void;
  /**
   * The connection ended. `clean` is true when the server ended it on purpose (closed, kicked, a
   * refusal) or the player left; false means it dropped and the caller should reconnect.
   * Not called after the caller itself calls `close()`.
   */
  onClose(info: { clean: boolean }): void;
}

export interface RoomConnection {
  send(message: ClientMessage): void;
  close(): void;
}

export interface RoomsApi {
  /** Open a new room hosted by the caller. The server issues the code. */
  create(choice?: RoomChoice): Promise<RoomInfo>;
  /** Whether this player may open a room. */
  options(): Promise<RoomOptions>;
  /** For an admin: these pools counted together, each question once. */
  poolCount(pools: number[]): Promise<PoolCount>;
  /** Check a code before joining. Does not join. */
  lookup(code: string): Promise<RoomLookup>;
  /** The event room right now. Asked every few seconds by a player who is waiting. */
  event(): Promise<EventStatus>;
  /** Open the live connection. The caller then sends `join`. Safe to call again after a drop: `join` resumes the same player. */
  connect(code: string, listener: RoomListener): RoomConnection;
}

export interface Api {
  referrals: ReferralsApi;
  friends: FriendsApi;
  leagues: LeaguesApi;
  duels: DuelsApi;
  rooms: RoomsApi;
}

// ---------- Account and sign-in (Live mode) ----------

/** The signed-in player, from `GET /v1/me`. */
export interface Me {
  id: number;
  displayName: string;
  phone: string | null;
  lang: 'en' | 'am';
  adult: boolean;
  role: 'player' | 'editor' | 'admin';
  status: string;
  telegram: { id?: number; username?: string } | null;
  createdAt?: string;
}

/** What every sign-in call returns. */
export interface AuthSession {
  accessToken: string;
  refreshToken: string;
  user: Me;
  isNew: boolean;
  merged?: boolean;
}

// ---------- Wallet (Live mode) ----------

/** Lives, coins and XP as the server keeps them. The same object comes back inside most game responses. */
export interface WalletView {
  lives: number;
  maxLives: number;
  /** ISO time the next life arrives, or null when full. */
  nextLifeAt: string | null;
  coins: number;
  xp: number;
  adsLeft: number;
}

// ---------- Daily Challenge (Live mode) ----------

export interface LocalizedText {
  en: string;
  am: string;
}

/** A question as the server serves it: choices in this player's own order, never the answer. */
export interface ServedQuestion {
  idx: number;
  total: number;
  questionId: string;
  category: string;
  difficulty: 'easy' | 'medium' | 'hard';
  text: LocalizedText;
  /** Opaque key of the question's picture, when it has one. */
  picture?: string;
  choices: [LocalizedText, LocalizedText, LocalizedText, LocalizedText];
  servedAt: string;
  timeLimitMs: number;
  remainingMs: number;
}

export interface DailyAnswerMark {
  idx: number;
  mark: 'correct' | 'wrong' | 'timeout';
  points: number;
}

export type DailyStatus = 'unavailable' | 'not_started' | 'in_progress' | 'finished';

/** The server's count of days played, from the Daily Challenge and the daily mini-games. */
export interface DailyStreak {
  current: number;
  best: number;
  lastDay: string | null;
  /** Days played among the last seven. */
  days: string[];
}

export interface DailyState {
  day: string;
  number: number;
  total: number;
  timeLimitMs: number;
  status: DailyStatus;
  score: number;
  correct: number;
  answers: DailyAnswerMark[];
  current: ServedQuestion | null;
  /** Missing from a server that has not been updated yet. */
  streak?: DailyStreak;
}

export interface DailySummary {
  day: string;
  number: number;
  score: number;
  correct: number;
  total: number;
  totalMs: number;
  answers: DailyAnswerMark[];
  streak?: DailyStreak;
}

export interface DailyNext {
  finished: boolean;
  question: ServedQuestion | null;
  summary: DailySummary | null;
}

export interface DailyAnswerResult {
  idx: number;
  mark: 'correct' | 'wrong' | 'timeout';
  pick: number | null;
  /** The right choice, as a position in the order the question was served. */
  correctPick: number;
  points: number;
  elapsedMs: number;
  fact: LocalizedText;
  score: number;
  correct: number;
  finished: boolean;
  summary: DailySummary | null;
}

// ---------- Leaderboards (Live mode) ----------

export interface ServerBoardRow {
  rank: number;
  name: string;
  score: number;
  correct: number;
  totalMs: number;
  /** Weekly board only. */
  daysPlayed?: number;
  me?: boolean;
}

export interface DailyBoardView {
  day: string;
  number: number;
  players: number;
  top: ServerBoardRow[];
  me: ServerBoardRow | null;
}

export interface WeeklyBoardView {
  weekStart: string;
  weekEnd: string;
  final: boolean;
  players: number;
  top: ServerBoardRow[];
  me: ServerBoardRow | null;
}

// ---------- Topic Play (Live mode) ----------

export interface RoundItem {
  questionId: string;
  level: 'easy' | 'medium' | 'hard';
  text: LocalizedText;
  choices: [LocalizedText, LocalizedText, LocalizedText, LocalizedText];
  picture?: string;
}

/** A round from its current question onwards: `items[0]` is question number `idx`. */
export interface RoundView {
  roundId: number;
  category: string;
  mode: string;
  level: string;
  idx: number;
  total: number;
  resumed: boolean;
  bonusCoins?: number;
  items: RoundItem[];
  wallet: WalletView;
}

export interface RoundSummary {
  correct: number;
  answered: number;
  total: number;
  xp: number;
  coins: number;
  /** finished | out_of_lives */
  status: string;
  doubled: boolean;
}

export interface RoundAnswerResult {
  idx: number;
  mark: 'correct' | 'wrong' | 'timeout' | 'skipped';
  pick: number | null;
  /** Null when the question was skipped. */
  correctPick: number | null;
  fact: LocalizedText;
  xp: number;
  coins: number;
  wallet: WalletView;
  level: string;
  levelChange: 'up' | 'down' | '';
  categoryXp: number;
  finished: boolean;
  status: string;
  summary: RoundSummary | null;
  nudge: { kind: 'switch' | 'fatigue'; bonusCoins?: number; suggest?: string[] } | null;
  next: RoundView | null;
}

export interface HintFifty {
  removed: number[];
  wallet: WalletView;
}

export interface DoubleResult {
  coins: number;
  doubled: boolean;
  wallet: WalletView;
}

export interface TopicStatView {
  id: string;
  sortOrder: number;
  icon: string;
  name: LocalizedText;
  level: string;
  xp: number;
  answered: number;
  accuracy: number;
  streak: number;
  bestStreak: number;
  playable: boolean;
  unseenLeft: number;
}

// ---------- Prizes (Live mode) ----------

export interface PrizeSponsor {
  id: number;
  name: string;
  tagline: LocalizedText;
  /** #RRGGBB */
  color: string;
  logoUrl: string;
  linkUrl: string;
  /** +251… */
  phones: string[];
}

/** A prize as its winner sees it. Status: awarded | claimed | paid. */
export interface MyPrize {
  id: number;
  weekStart: string;
  place: number;
  amount: number;
  sponsor: PrizeSponsor | null;
  status: string;
  claimPhone: string | null;
}

export interface PrizesNow {
  weekStart: string;
  weekEnd: string;
  sponsor: PrizeSponsor | null;
  amounts: number[];
  minDays: number;
  eligibility: { signedUp: boolean; adult: boolean; enoughDays: boolean; daysPlayed: number; eligible: boolean };
  /** Your prizes still waiting for a payout number. */
  claimable: MyPrize[];
}

export interface PrizeWinner {
  place: number;
  name: string;
  score: number;
  amount: number;
  status: string;
  me?: boolean;
}

export interface PrizesLastWeek {
  weekStart: string;
  weekEnd: string;
  settled: boolean;
  sponsor: PrizeSponsor | null;
  amounts: number[];
  winners: PrizeWinner[];
  me: MyPrize | null;
}

// ---------- Mini-games (Live mode) ----------

export interface GameDayState {
  /** blitz | groups | player | wordle-en | wordle-am */
  id: string;
  maxPoints: number;
  costs: Record<string, number>;
  played: boolean;
  solved: boolean;
  points: number;
  counted: number;
  coins: number;
}

export interface GamesState {
  day: string;
  pointsCap: number;
  pointsToday: number;
  pointsLeft: number;
  coinsPerSolve: number;
  games: GameDayState[];
  wallet: WalletView;
}

export interface GameSpendResult {
  applied: boolean;
  wallet: WalletView;
}

export interface GameResultReply {
  game: string;
  day: string;
  points: number;
  solved: boolean;
  coins: number;
  counted: number;
  pointsToday: number;
  replayed: boolean;
  wallet: WalletView;
}

export interface GamePracticeStart {
  practiceId: number;
  status: string;
  wallet: WalletView;
}

export interface GamePracticeEnd {
  practiceId: number;
  game: string;
  status: string;
  coins: number;
  capped: boolean;
  wallet: WalletView;
}
