import {
  ExchangedSession,
  exchangeSessionToken,
  portalUrlForToken,
  SessionIdentity,
  SessionUnavailableError,
  verifySessionBearer,
} from '@/session/platform-session';

export type PageSession = { session: ExchangedSession; identity: SessionIdentity };
export type SessionRecovery = { retries: number; portalUrl: string | null };
type PageSearchParams = { [key: string]: string | string[] | undefined };

/**
 * Starts the session for a page load. The token in the page URL is exchanged here, which spends it,
 * so the URL is useless to anyone who sees it afterwards. Resolves to null when the token cannot
 * start a session: it is missing, unreadable, expired or was already exchanged by an earlier load.
 */
export const startPageSession = async (searchParams: PageSearchParams): Promise<PageSession | null> => {
  const { token } = searchParams;
  if (typeof token !== 'string' || !token) return null;
  try {
    const session = await exchangeSessionToken(token);
    if (!session) return null;
    const identity = await verifySessionBearer(session.bearer);
    return identity ? { session, identity } : null;
  } catch (error: unknown) {
    // The platform being unreachable leaves the page without a session; the browser then asks the
    // host for a new token and loads again.
    if (error instanceof SessionUnavailableError) return null;
    throw error;
  }
};

// What a page without a session needs to get one: how often it has tried, and which portal to ask.
export const sessionRecoveryFor = async (searchParams: PageSearchParams): Promise<SessionRecovery> => {
  const { token } = searchParams;
  const retries = Number(searchParams.session_retry);
  return {
    retries: Number.isInteger(retries) && retries > 0 ? retries : 0,
    portalUrl: typeof token === 'string' && token ? await portalUrlForToken(token) : null,
  };
};
