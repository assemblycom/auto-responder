export const TOKEN_QUERY_PARAM = 'token';
export const SESSION_EXCHANGE_PATH = '/api/session/exchange';
// Counts the reloads a page has made to start a session, so a page that cannot get one stops trying.
export const SESSION_RETRY_QUERY_PARAM = 'session_retry';
export const MAX_SESSION_RETRIES = 2;

// What a server action answers when the bearer it was called with no longer has a session.
export type SessionEnded = { sessionEnded: true };
export const SESSION_ENDED: SessionEnded = { sessionEnded: true };

export const isSessionEnded = (value: unknown): value is SessionEnded =>
  typeof value === 'object' && value !== null && (value as { sessionEnded?: unknown }).sessionEnded === true;
