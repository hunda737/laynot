export type Localized = { en: string; am: string };
export type Role = 'player' | 'editor' | 'admin';
export type QuestionStatus = 'draft' | 'in_review' | 'published' | 'retired';
export type Difficulty = 'easy' | 'medium' | 'hard';
export type UserStatus = 'active' | 'banned' | 'deleted';
export type Lang = 'en' | 'am';

export interface ApiErrorBody {
  error: { code: string; message: string };
}

export interface User {
  id: number;
  displayName: string;
  phone: string | null;
  lang: Lang;
  tzOffset: number;
  adult: boolean;
  role: Role;
  status: UserStatus;
  telegram: { id: number; username?: string } | null;
  /** The portal username. Missing for players and for staff who only use Telegram codes. */
  username?: string;
  createdAt: string;
  lastSeenAt: string;
}

export interface Session {
  accessToken: string;
  accessTokenExpiresAt: string; // 15 minutes
  refreshToken: string;
  refreshTokenExpiresAt: string; // 30 days; replaced on every refresh
  user: User;
  isNew: boolean;
}

export interface Category {
  id: string;
  sortOrder: number;
  icon: string;
  color: string;
  name: Localized;
  /** In no new game, and players don't see it. */
  hidden: boolean;
  /** How many questions category play can serve now, or could if the category were shown. */
  servable: number;
  /** Shown, with enough servable questions for Topic Play. */
  playable: boolean;
  /** How many questions Topic Play needs. */
  needed: number;
  counts: Record<QuestionStatus, number>;
  /** Something refers to it, so it can be hidden but not deleted. */
  used: boolean;
  updatedAt: string;
}

export type Choices = [Localized, Localized, Localized, Localized];

export interface Question {
  id: string; // "bks-101", "gen-26"; assigned by the server
  category: string;
  difficulty: Difficulty;
  text: Localized;
  choices: Choices; // choices[0] IS ALWAYS THE CORRECT ANSWER
  fact: Localized; // shown after answering
  /** The key of the picture the question is about, or "". */
  picture: string;
  daily: boolean; // eligible for the Daily Challenge pool
  status: QuestionStatus;
  ord: number;
  version: number;
  createdBy: number | null;
  updatedBy: number | null;
  reviewedBy: number | null;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
  /** The first tag is the subtopic: two questions in a row never share it. */
  tags: string[];
  /** Near-duplicates and translations share a group id; a player who saw one never gets the other. */
  groupId: string | null;
  expiresAt: string | null;
  /** The editor's level beats what players' answers say. */
  levelLocked: boolean;
  /** Set by the server once about 200 players have answered; this is the level the game serves. */
  measuredLevel: Difficulty | null;
  /** The last Daily Challenge it appeared in. It joins category play 30 days later. */
  lastDailyDay: string | null;
}

/** What saving a question returns. `exposure` is set when a question many players have already seen is
 *  reserved for the Daily Challenge: they would have an edge on the leaderboard. */
export type SavedQuestion = Question & { exposure?: { players: number } };

/** A live question pool a question is in. */
export interface PoolRef {
  id: number;
  name: string;
}

export interface QuestionListItem extends Question {
  openReports: number;
  livePools?: PoolRef[];
}

/** The editable part of a question. */
export interface Content {
  category: string;
  difficulty: Difficulty;
  text: Localized;
  choices: Choices;
  fact: Localized;
  picture: string;
  daily: boolean;
  tags: string[];
  groupId: string;
  /** A date (YYYY-MM-DD, the last day it may be served) or null. The API layer converts it. */
  expiresAt: string | null;
  levelLocked: boolean;
}

export type RevisionAction =
  | 'created'
  | 'edited'
  | 'submitted'
  | 'approved'
  | 'rejected'
  | 'retired'
  | 'reopened';

export interface Revision {
  id: number;
  version: number;
  action: RevisionAction;
  snapshot: Content;
  actorId: number | null;
  note: string;
  createdAt: string;
}

export type ReportReason = 'wrong_answer' | 'typo' | 'unclear' | 'offensive' | 'other';
export type ReportStatus = 'open' | 'resolved' | 'dismissed';

export interface Report {
  id: number;
  questionId: string;
  questionText: string;
  userId: number;
  reason: ReportReason;
  note: string;
  status: ReportStatus;
  createdAt: string;
  resolvedBy: number | null;
  resolvedAt: string | null;
}

/** What players' answers say about a question. First-try figures count each player's first answer only. */
export interface QuestionStats {
  shown: number;
  answered: number;
  correct: number;
  firstAnswered: number;
  firstCorrect: number;
  skips: number;
  /** Average time to answer in the Daily Challenge (milliseconds), the only mode with a timer. */
  avgMs: number;
}

/** Newest revision first, max 50; open reports only. */
export interface QuestionDetail extends Question {
  revisions: Revision[];
  reports: Report[];
  /** null until someone has seen the question. */
  stats: QuestionStats | null;
  livePools?: PoolRef[];
}

export type WarningCode = 'size' | 'mix' | 'category' | 'subtopic' | 'reuse' | 'released' | 'retired' | 'expired' | 'hidden';

/** Something to look at in a daily set. None of them stop it being played. */
export interface DayWarning {
  code: WarningCode;
  message: string;
  question?: string;
}

/**
 * empty: nothing picked yet. draft: being picked, or full and waiting to be approved. approved: reviewed, and
 * the only status players can play. A day that isn't approved shows players "unavailable".
 */
export type DayStatus = 'empty' | 'draft' | 'approved';

export interface ScheduleDay {
  day: string;
  number: number;
  status: DayStatus;
  /** Approved, so players can play it. */
  playable: boolean;
  /** Played, or in the past: it won't change. */
  frozen: boolean;
  attempts: number;
  /** Questions picked so far. */
  count: number;
  /** Questions a day should have (the setting). */
  target: number;
  warnings: DayWarning[];
}

export interface LevelCount {
  level: Difficulty;
  count: number;
}

/** One day of the schedule. Each player sees the choices in an order of their own. */
export interface DayView {
  day: string;
  number: number; // "Laynot #26"
  status: DayStatus;
  frozen: boolean;
  attempts: number;
  target: number;
  /** How many of each level the target aims for (4 easy, 4 medium, 2 hard for ten). */
  mix: LevelCount[];
  warnings: DayWarning[];
  builtAt: string | null;
  approvedBy: number | null;
  approvedAt: string | null;
  /** In the order the editor chose, which is the order players get them. */
  items: { level: Difficulty; question: Question }[];
}

/** A question an editor could add to a day. */
export type Candidate = Question & {
  /** Has been in category play since its last daily day. */
  released: boolean;
  /** How many players have already met it. */
  playersSeen: number;
};

export interface CandidateList {
  questions: Candidate[];
  total: number;
  page: number;
  /** Available by level, whatever the filters. */
  counts: Record<Difficulty, number>;
  /** Reserved for daily but not published yet, so not pickable. */
  pending: number;
}

export interface DailySettings {
  dailyCount: number;
  minDailyCount: number;
  maxDailyCount: number;
}

export type HealthStatus = 'ok' | 'low' | 'empty' | 'nodata';

export interface HealthCell {
  level: Difficulty;
  servable: number;
  activePlayers: number;
  answersPerDayP90: number;
  unseenP10: number | null;
  runwayDays: number | null;
  status: HealthStatus;
}

export interface CategoryHealth {
  id: string;
  name: Localized;
  /** Hidden by an admin. */
  hidden: boolean;
  playable: boolean;
  servable: number;
  levels: HealthCell[];
}

export interface DailyHealth {
  level: Difficulty;
  reserve: number;
  perDay: number;
  /** reserve / perDay: how many days of sets it can fill before a question repeats. */
  days: number;
  status: 'ok' | 'short' | 'low';
}

export interface PoolHealth {
  runwayTargetDays: number;
  reuseTargetDays: number;
  windowDays: number;
  categories: CategoryHealth[];
  daily: DailyHealth[];
}

export type AttentionReason = 'too_easy' | 'too_hard' | 'reported' | 'skipped' | 'expiring';

export interface AttentionItem {
  id: string;
  reason: AttentionReason;
  detail: string;
  category: string;
  level: Difficulty;
  text: string;
  status: QuestionStatus;
  expiresAt?: string;
}

export interface QuestionList {
  questions: QuestionListItem[];
  total: number;
  page: number;
}

export interface ReportList {
  reports: Report[];
  page: number;
}

export interface UserList {
  users: User[];
  page: number;
}

export interface QuestionListParams {
  status?: QuestionStatus | '';
  category?: string;
  difficulty?: Difficulty | '';
  /** 'true' for the questions reserved for the Daily Challenge, 'false' for category ones. */
  daily?: 'true' | 'false' | '';
  q?: string;
  page?: number;
}

/** One problem in a CSV upload. `row` is the line in the file (the header is line 1); 0 means the whole file. */
export interface ImportRowError {
  row: number;
  message: string;
}

/** What a CSV upload returns. Nothing is created unless `errors` is empty and `dryRun` is false. */
export interface ImportReport {
  rows: number;
  created: number;
  dryRun: boolean;
  errors: ImportRowError[];
}

export type ReportStatusFilter = ReportStatus | 'all';

/** The fields PATCH accepts (the server rejects unknown ones). */
export type ContentPatch = Partial<Content>;

export type WorkflowAction = 'submit' | 'approve' | 'reject' | 'retire' | 'reopen';

/** What can be done to many questions at once. 'publish' approves, and for admins takes drafts live too. */
export type BulkAction = 'submit' | 'publish' | 'reject' | 'retire' | 'reopen';

export interface BulkResult {
  done: string[];
  failed: { id: string; code: string; message: string }[];
}

/** The most questions one bulk request may change. */
export const MAX_BULK = 500;

export const PAGE_SIZE = 50;

/** One line of the weekly leaderboard: a player's best five daily scores added together. */
export interface WeekEntry {
  rank: number;
  name: string;
  score: number;
  correct: number;
  /** Time taken on the days that counted. Splits ties. */
  totalMs: number;
  /** Finished days in the week, whether or not they counted. */
  daysPlayed: number;
  me?: boolean;
  /** Meets the prize rules (a name, 18+ declared, enough finished days). Staff see it on every line. */
  prizeEligible?: boolean;
}

export interface WeekBoard {
  /** The Monday and the Sunday of the week, YYYY-MM-DD. */
  weekStart: string;
  weekEnd: string;
  /** The week is over, so the standings won't change. */
  final: boolean;
  /** Players with at least one finished day, and counted. */
  players: number;
  top: WeekEntry[];
  me: WeekEntry | null;
}

// --- Prizes and sponsors ---------------------------------------------------------------------

export interface Sponsor {
  id: number;
  name: string;
  tagline: Localized;
  /** #RRGGBB */
  color: string;
  logoUrl: string;
  linkUrl: string;
  /** +251… */
  phones: string[];
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Every field is optional on PATCH. On create only the name is required. */
export interface SponsorInput {
  name?: string;
  tagline?: Localized;
  color?: string;
  logoUrl?: string;
  linkUrl?: string;
  phones?: string[];
  active?: boolean;
}

export type PrizeStatus = 'awarded' | 'claimed' | 'paid';

export interface Prize {
  id: number;
  weekStart: string;
  place: number;
  userId: number;
  /** The winner's name when the week settled. */
  name: string;
  /** Birr */
  amount: number;
  sponsorId: number | null;
  rank: number;
  score: number;
  correct: number;
  totalMs: number;
  daysPlayed: number;
  status: PrizeStatus;
  /** The winner has given a number to be paid on. */
  claimed: boolean;
  /** Admins only; null for editors and until claimed. */
  claimPhone: string | null;
  paidBy: number | null;
  paidByName: string | null;
  paidAt: string | null;
  paidNote: string;
}

export type SkipReason = 'no_name' | 'not_adult' | 'too_few_days';

/** A player ranked above the last winner who wasn't eligible. */
export interface SkippedPlayer {
  userId: number;
  name: string;
  rank: number;
  score: number;
  daysPlayed: number;
  reasons: SkipReason[];
}

export type PrizeAction = 'assigned' | 'settled' | 'resettled' | 'claimed' | 'claim_updated' | 'paid';

export interface PrizeEvent {
  id: number;
  prizeId: number | null;
  action: PrizeAction;
  /** null: the system did it. */
  actorId: number | null;
  actorName: string | null;
  note: string;
  createdAt: string;
}

export interface PrizeWeek {
  weekStart: string;
  weekEnd: string;
  /** The week is over, so it can be settled. */
  final: boolean;
  settled: boolean;
  settledAt: string | null;
  settledBy: number | null;
  /** The frozen sponsor once settled, otherwise what rotation would pick now. */
  sponsor: Sponsor | null;
  /** The sponsor or amounts were set by hand. */
  assigned: boolean;
  /** Birr for first, second and third place. */
  amounts: number[];
  winners: Prize[];
  skipped: SkippedPlayer[];
  events: PrizeEvent[];
}

export interface PrizeWeekSummary {
  weekStart: string;
  weekEnd: string;
  final: boolean;
  settled: boolean;
  settledAt: string | null;
  sponsorName: string | null;
  winners: number;
  /** Claimed or paid. */
  claimed: number;
  paid: number;
  totalAmount: number;
}

/** PUT body: replaces the week's assignment. */
export interface AssignWeekBody {
  /** null or missing: let rotation choose. */
  sponsorId?: number | null;
  /** Missing: the default amounts. */
  amounts?: number[];
}

// --- Referrals -------------------------------------------------------------------------------
// Not served by the backend yet. The shapes are the contract in docs/social-api-contract.md.

export interface ReferralSettings {
  enabled: boolean;
  /** Coins the inviter earns when their friend qualifies. */
  referrerCoins: number;
  /** Coins the invited friend earns when they qualify. */
  refereeCoins: number;
  dailyCap: number;
  lifetimeCap: number;
  /** Largest values the server accepts, so the form can validate before saving. */
  limits: { maxCoins: number; maxDailyCap: number; maxLifetimeCap: number };
}

/** PUT body: every field except `limits`. */
export type ReferralSettingsInput = Omit<ReferralSettings, 'limits'>;

export type ReferralStatus = 'pending' | 'qualified' | 'rewarded' | 'revoked';

export interface AdminReferral {
  id: number;
  referrerId: number;
  /** Null when the player has no name yet. */
  referrerName: string | null;
  refereeId: number;
  refereeName: string | null;
  status: ReferralStatus;
  /** Set by the server's fraud checks, or by staff. */
  flagged: boolean;
  flagReason: string | null;
  /** Coins paid to the inviter for this friend. */
  coinsPaid: number;
  createdAt: string;
  rewardedAt: string | null;
}

export interface ReferralStats {
  invited: number;
  qualified: number;
  rewarded: number;
  flagged: number;
  coinsPaid: number;
}

export interface ReferralList {
  referrals: AdminReferral[];
  /** Whole-program totals, not just this page. */
  stats: ReferralStats;
}

// --- Leagues ---------------------------------------------------------------------------------
// Not served by the backend yet. The shapes are the contract in docs/social-api-contract.md.

export type LeagueStatus = 'open' | 'closed';

export interface AdminLeague {
  id: string;
  name: string;
  ownerId: number;
  /** Null when the owner has no name yet. */
  ownerName: string | null;
  /** Members including the owner. */
  memberCount: number;
  status: LeagueStatus;
  createdAt: string;
  closedAt: string | null;
}

export interface AdminLeagueMember {
  userId: number;
  name: string | null;
  role: 'owner' | 'member';
  joinedAt: string;
}

export interface AdminLeagueDetail {
  league: AdminLeague;
  members: AdminLeagueMember[];
}

export interface AdminLeagueList {
  leagues: AdminLeague[];
}

// --- Duels -----------------------------------------------------------------------------------
// Not served by the backend yet. The shapes are the contract in docs/social-api-contract.md.

/** open: nobody has accepted yet. waiting: a turn is still to be played. voided: cancelled by an admin. */
export type DuelStatus = 'open' | 'waiting' | 'finished' | 'expired' | 'voided';

export interface AdminDuel {
  id: string;
  category: string;
  level: string;
  status: DuelStatus;
  challengerId: number;
  challengerName: string | null;
  /** Null while the challenge is open. */
  opponentId: number | null;
  opponentName: string | null;
  /** Null until that player has played. */
  challengerScore: number | null;
  opponentScore: number | null;
  /** The winner's user id. Null for a draw, or while unfinished. */
  winnerId: number | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface DuelAnswerRow {
  mark: 'correct' | 'wrong' | 'timeout';
  points: number;
}

export interface AdminDuelDetail {
  duel: AdminDuel;
  /** Ids from the shared question bank, in play order. */
  questions: string[];
  /** Null until that player has played. */
  challengerAnswers: DuelAnswerRow[] | null;
  opponentAnswers: DuelAnswerRow[] | null;
  /** Why an admin voided it. Set only when status is voided. */
  voidNote: string | null;
}

export interface AdminDuelList {
  duels: AdminDuel[];
}

// --- Live rooms ------------------------------------------------------------------------------
// The shapes are the contract in docs/social-api-contract.md §4.

/** The room's stage, as the players see it. */
export type RoomPhase = 'lobby' | 'question' | 'reveal' | 'final';

/** An open Live Room. `id` is unique per game: room codes are reused after a room closes, so never key on `code`. */
export interface AdminRoom {
  id: string;
  /** The 4-digit code players type to join. */
  code: string;
  hostId: number;
  hostName: string | null;
  phase: RoomPhase;
  /** The question in progress, 0-based. -1 in the lobby. */
  index: number;
  total: number;
  /** Players in the room, the host included. */
  players: number;
  maxPlayers: number;
  createdAt: string;
  /** Null while it is still in the lobby. */
  startedAt: string | null;
}

export interface AdminRoomPlayer {
  userId: number;
  name: string | null;
  host: boolean;
  /** False while a player's connection is down. They keep their place and can resume. */
  connected: boolean;
  /** Null until the game starts. */
  score: number | null;
  correct: number | null;
}

export interface AdminRoomDetail {
  room: AdminRoom;
  players: AdminRoomPlayer[];
}

export interface AdminRoomList {
  rooms: AdminRoom[];
}

/** How a started game ended: at the last question, closed by staff, everyone left, or the server stopped. */
export type GameEnd = 'finished' | 'closed' | 'abandoned' | 'shutdown';

/** A started game that has ended. `id` is the id its room had. */
export interface RoomGame {
  id: string;
  code: string;
  hostId: number;
  hostName: string | null;
  /** The topic the host chose; '' when none. */
  category: string;
  poolId: number | null;
  /** Every name in one text. '' when the host chose no pool, or the pool was gone by the time the game was saved. */
  poolName: string;
  /** Every pool the host chose. Same order; a name is '' when that pool was gone by then. */
  poolIds: number[];
  poolNames: string[];
  maxPlayers: number;
  questions: number;
  createdAt: string;
  startedAt: string;
  endedAt: string;
  ended: GameEnd;
  /** Everyone who was in the game when it started. */
  players: number;
}

export interface RoomGamePlayer {
  userId: number;
  name: string | null;
  host: boolean;
  /** Left, or was removed, before the game ended. */
  left: boolean;
  /** Null for a player who left. */
  rank: number | null;
  score: number;
  correct: number;
  coins: number;
}

/** One question that was asked, and how the players did on it. */
export interface RoomGameQuestion {
  index: number;
  questionId: string;
  text: { en: string; am: string };
  right: number;
  wrong: number;
  noAnswer: number;
}

export interface RoomGameDetail {
  game: RoomGame;
  /** Highest score first. */
  players: RoomGamePlayer[];
  questions: RoomGameQuestion[];
}

export interface RoomGameList {
  games: RoomGame[];
  total: number;
  page: number;
}

/** The live event: one link that always opens its current room. */
export interface LiveEvent {
  /** Empty until the server knows the bot's and the app's names. */
  link: string;
  on: boolean;
  /** The current room's game id. Null when no event is on, or its room has closed. */
  gameId: string | null;
}

// --- Broadcasts -------------------------------------------------------------------------------

export type BroadcastAudience = 'all' | 'en' | 'am';

export interface BroadcastButton {
  text: string;
  /** play opens the game; link opens `url`. */
  kind: 'play' | 'link';
  url?: string;
}

export interface Broadcast {
  id: number;
  title: string;
  body: string;
  hasImage: boolean;
  buttons: BroadcastButton[];
  audience: BroadcastAudience;
  status: 'queued' | 'sending' | 'done' | 'cancelled';
  total: number;
  sent: number;
  /** Players who had blocked the bot. */
  blocked: number;
  failed: number;
  createdBy: string;
  createdAt: string;
  finishedAt: string | null;
}

export interface BroadcastInput {
  title: string;
  body: string;
  imageId: number | null;
  buttons: BroadcastButton[];
  audience: BroadcastAudience;
  /** Send it only to the admin who asks. */
  test: boolean;
}

export interface BroadcastList {
  broadcasts: Broadcast[];
  /** `audience` is how many players the bot can write to. */
  bot: { online: boolean; audience: Record<BroadcastAudience, number> };
}

/** A named set of questions for live rooms. `usable` is what a room can play now. */
export interface LivePool {
  id: number;
  name: string;
  active: boolean;
  questions: number;
  usable: number;
  /** Left out only because their category is hidden. */
  paused: number;
  levels: Record<Difficulty, number>;
  /** `usable` with near duplicates counted once, and how many of those the current round has not played. */
  total: number;
  left: number;
}

export interface PoolChange {
  done: string[];
  failed: { id: string; code: string; message: string }[];
  /** Categories that drop out of Topic Play. */
  hides: { id: string; name: { en: string; am: string }; servable: number }[];
}

export interface LiveRoomSettings {
  creators: 'admins' | 'everyone';
  maxPlayers: number;
  minPlayers: number;
  maxAllowed: number;
  /** How many questions a new room's game has, and the range it may be set to. */
  questions: number;
  minQuestions: number;
  maxQuestions: number;
}

/** The first page's numbers. Players are active accounts with the player role: staff are left out. */
export interface DashboardSummary {
  players: { total: number; newToday: number; activeToday: number };
  todo: { inReview: number; openReports: number; prizesClaimed: number };
  /** Daily Challenges finished per day: the last seven days, today last. */
  daily: { day: string; finished: number }[];
}
