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
}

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

/** Newest revision first, max 50; open reports only. */
export interface QuestionDetail extends Question {
  revisions: Revision[];
  reports: Report[];
}

export interface DailyPreview {
  day: string;
  number: number; // "Laynot #26"
  frozen: boolean; // true once served to players; it will not change
  /** order[k] = index into choices shown at position k */
  items: { order: [number, number, number, number]; question: Question }[];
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
  q?: string;
  page?: number;
}

export type ReportStatusFilter = ReportStatus | 'all';

/** The fields PATCH accepts (the server rejects unknown ones). */
export type ContentPatch = Partial<Content>;

export type WorkflowAction = 'submit' | 'approve' | 'reject' | 'retire' | 'reopen';

export const PAGE_SIZE = 50;
