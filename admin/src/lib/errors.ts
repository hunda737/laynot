export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  /** The parsed response body, for answers that carry more than a message (a CSV import's 422 report). */
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const FALLBACKS: Record<string, string> = {
  network: "Can't reach the server. Check your connection and the API address, then try again.",
  rate_limited: 'Too many requests. Wait a moment and try again.',
  internal: 'Something went wrong on the server. Try again in a moment.',
  version_conflict: 'Someone saved this question while you were editing.',
  bad_status: "This question's status changed. Reload to see the latest.",
  already_reported: 'This was already reported.',
  forbidden: "You don't have access to this.",
  banned: 'This account is banned.',
  token_invalid: 'Your session has expired. Sign in again.',
  unauthorized: 'Sign in to continue.',
  not_found: 'That item no longer exists.',
  already_paid: 'That prize has already been paid.',
  not_claimed: "The winner hasn't given a number to be paid on yet.",
  week_not_final: "That week isn't over yet.",
  week_settled: 'That week has settled, so its sponsor and prizes are fixed.',
  week_not_settled: "That week hasn't been settled yet.",
  referral_settled: "That referral's reward has already been taken back.",
  duel_not_found: "That duel doesn't exist.",
  duel_voided: 'That duel has already been voided.',
  league_not_found: "That league doesn't exist.",
  league_closed: 'That league is already closed.',
  room_not_found: 'That room has already closed.',
  room_player_not_found: "That player isn't in the room any more.",
  not_a_member: 'That player is no longer in the league.',
  referral_invalid: 'Check the reward and limit values.',
};

/** The server's message is written for people, so prefer it. Fall back by code. */
export function friendlyMessage(err: unknown): string {
  if (err instanceof ApiError) {
    return err.message || FALLBACKS[err.code] || 'Something went wrong.';
  }
  if (err instanceof Error && err.message) return err.message;
  return 'Something went wrong.';
}

/**
 * For screens built ahead of their backend endpoints (see BACKEND_GAPS.md): a 404 on the
 * screen's own list or settings route means the server doesn't have the feature yet, so
 * say that instead of "that item no longer exists". Any other error is returned as it is.
 */
export function notServedYet(err: unknown, feature: string): unknown {
  return err instanceof ApiError && err.status === 404 ? new Error(`${feature} isn't available on this server yet.`) : err;
}

export function isApiError(err: unknown, code?: string): err is ApiError {
  return err instanceof ApiError && (code === undefined || err.code === code);
}
