import { AssemblyBridge } from '@assembly-js/app-bridge';
import { isSessionEnded, SESSION_EXCHANGE_PATH, SessionEnded } from '@/session/constants';

export type BrowserSession = { bearer: string; expiresAt: number };
/** A renewal that failed for a reason that is not about the session, such as the server being down. */
export class SessionRenewalError extends Error {
  constructor() {
    super('The session could not be renewed. Please try again.');
  }
}

const SERVER_ERROR = 500;
// Renewed this long before the bearer expires, so a request never goes out with a dead one.
const RENEW_BEFORE_EXPIRY_MS = 5 * 60_000;
const MIN_RENEW_DELAY_MS = 30_000;

// Held in memory only. The session token in the page URL was spent to get it, and a new one always
// comes the same way: a fresh token from the host, exchanged once.
let session: BrowserSession | null = null;
let renewing: Promise<string | null> | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

const schedule = () => {
  clearTimeout(timer);
  // Once the bearer is dead the next refused request renews it, so the timer has nothing left to protect.
  if (!session || session.expiresAt * 1000 <= Date.now()) return;
  const delay = Math.max(session.expiresAt * 1000 - Date.now() - RENEW_BEFORE_EXPIRY_MS, MIN_RENEW_DELAY_MS);
  timer = setTimeout(() => void renewSession().catch(() => null), delay);
};

const setSession = (next: BrowserSession) => {
  session = next;
  schedule();
};

// The server renders a page with the bearer it exchanged the URL token for. A re-render passes the
// same one again, which must not replace a newer bearer this page has fetched since.
export const adoptServerSession = (initial: BrowserSession): void => {
  if (!session || initial.expiresAt > session.expiresAt) setSession(initial);
};

// The bridge only answers hosts it knows, so a workspace on a custom portal domain has to be named.
export const allowHostOrigin = (portalUrl: string): void => {
  AssemblyBridge.configure({ additionalOrigins: [portalUrl] });
};

/**
 * Asks the host for a new session token; resolves to null when it cannot provide one. Outside an
 * iframe there is no host to answer, and the bridge would wait out its full timeout.
 */
export const requestHostToken = async (): Promise<string | null> => {
  if (typeof window === 'undefined' || window.parent === window) return null;
  try {
    return (await AssemblyBridge.sessionToken.refresh()).token || null;
  } catch {
    return null;
  }
};

const exchange = async (): Promise<string | null> => {
  const token = await requestHostToken();
  if (!token) return null;
  const response = await fetch(SESSION_EXCHANGE_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  // A server error says nothing about the token; only a refusal means there is no session to be had.
  if (response.status >= SERVER_ERROR) throw new SessionRenewalError();
  if (!response.ok) return null;
  const next = (await response.json()) as BrowserSession;
  setSession(next);
  return next.bearer;
};

/**
 * Gets a new bearer through the host. Resolves to null when there is no session to be had: the host
 * gave no token, or the platform refused the one it gave. Rejects with SessionRenewalError when the
 * attempt itself failed, which is worth trying again. Concurrent callers share one renewal, because
 * each exchange spends the token it was given.
 */
export const renewSession = (): Promise<string | null> => {
  renewing ??= exchange()
    .catch(() => {
      throw new SessionRenewalError();
    })
    .finally(() => {
      renewing = null;
      // A renewal that got no bearer leaves the current one in place and is tried again while it still works.
      schedule();
    });
  return renewing;
};

/**
 * Runs a call to this app's server with the session bearer. When the server answers that the
 * session behind the bearer ended, it gets a new one through the host and runs the call once more.
 * Rejects with SessionRenewalError when a new bearer could not be fetched for a passing reason.
 */
export const withSession = async <T>(
  call: (bearer: string | null) => Promise<T | SessionEnded>,
): Promise<T | SessionEnded> => {
  const bearer = session?.bearer ?? null;
  const result = await call(bearer);
  if (!isSessionEnded(result)) return result;

  // Another call may have renewed the session while this one was in flight.
  const current = session?.bearer ?? null;
  const fresh = current && current !== bearer ? current : await renewSession();
  return fresh ? call(fresh) : result;
};
