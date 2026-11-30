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
};

/** The server's message is written for people, so prefer it. Fall back by code. */
export function friendlyMessage(err: unknown): string {
  if (err instanceof ApiError) {
    return err.message || FALLBACKS[err.code] || 'Something went wrong.';
  }
  if (err instanceof Error && err.message) return err.message;
  return 'Something went wrong.';
}

export function isApiError(err: unknown, code?: string): err is ApiError {
  return err instanceof ApiError && (code === undefined || err.code === code);
}
