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
  name: Localized;
  /** How many questions category play can serve now. */
  servable: number;
  /** True from 30 servable questions; below that Topic Play hides the category. */
  playable: boolean;
}

export type Choices = [Localized, Localized, Localized, Localized];

export interface Question {
  id: string; // "bks-101", "gen-26"; assigned by the server
  category: string;
  difficulty: Difficulty;
  text: Localized;
  choices: Choices; // choices[0] IS ALWAYS THE CORRECT ANSWER
  fact: Localized; // shown after answering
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

export interface QuestionListItem extends Question {
  openReports: number;
}

/** The editable part of a question. */
export interface Content {
  category: string;
  difficulty: Difficulty;
  text: Localized;
  choices: Choices;
  fact: Localized;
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
}

export type WarningCode = 'size' | 'mix' | 'category' | 'subtopic' | 'reuse' | 'released' | 'retired' | 'expired';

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

export const PAGE_SIZE = 50;
