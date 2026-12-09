import { assemblyApi, OpenAPI } from '@assembly-js/node-sdk';
import { z } from 'zod';
import packageJson from '../../package.json';

const VIEWER_BEARER_HEADER = 'X-Assembly-Viewer-Bearer';
const API_KEY_HEADER = 'X-API-KEY';
const SDK_VERSION_HEADER = 'X-Assembly-SDK-Version';
// The verify call takes the bare app key, which the SDK cannot be created with, so it is sent by hand.
// It still names the SDK version: a call without it makes the platform forget this app's SDK version
// and mint tokens that have no session.
const SDK_VERSION = packageJson.dependencies['@assembly-js/node-sdk'].replace(/^[^\d]*/, '');
// The only refusals that are about the bearer itself.
const REJECTION_CODES = new Set(['invalid_token', 'token_expired']);
// How long a verified bearer is trusted before the platform is asked again.
const VERIFIED_FOR_MS = 60_000;
const MAX_CACHED_BEARERS = 5_000;
const UNAUTHORIZED = 401;
const SERVER_ERROR = 500;

const ExchangeResponseSchema = z.object({
  token: z.string().min(1),
  tokenExpiresAt: z.number(),
});
const IdentitySchema = z.object({
  workspaceId: z.string(),
  internalUserId: z.string().optional(),
  clientId: z.string().optional(),
  companyId: z.string().optional(),
});
const VerifyResponseSchema = IdentitySchema.extend({
  expiresAt: z.number(),
  callerAppId: z.string().optional(),
});

export type SessionIdentity = z.infer<typeof IdentitySchema>;
export type ExchangedSession = { bearer: string; expiresAt: number };

/** The platform could not answer. This says nothing about the token or bearer that was sent. */
export class SessionUnavailableError extends Error {}

export const appApiKey = (): string => {
  const key = process.env.ASSEMBLY_API_KEY || process.env.COPILOT_API_KEY;
  if (!key) throw new Error('Missing required app API key.');
  return key;
};

// Logged with the status only: the platform's refusal is otherwise invisible, and neither the key
// nor the bearer may reach the logs.
const unavailable = (step: string, status: number) => {
  console.error(`Session ${step} failed`, { status });
  return new SessionUnavailableError(`Session ${step} failed`);
};

// A request that got no answer at all is the platform being out of reach, the same as a 5xx from it.
const NO_RESPONSE = 0;
const reach = async (step: string, send: () => Promise<Response>): Promise<Response> => {
  try {
    return await send();
  } catch {
    throw unavailable(step, NO_RESPONSE);
  }
};

/**
 * Trades the session token from the page URL for a bearer. The platform allows this once per token,
 * so the URL stops being a credential the moment the page has loaded. Resolves to null when the
 * token is unreadable, has no session, has expired or was already exchanged.
 */
export const exchangeSessionToken = async (token: string): Promise<ExchangedSession | null> => {
  const apiKey = appApiKey();
  let sdk: Awaited<ReturnType<typeof assemblyApi>>;
  let payload: { workspaceId?: string; tokenId?: string } | undefined;
  try {
    sdk = await assemblyApi({ apiKey, token });
    payload = await sdk.getTokenPayload?.();
  } catch {
    return null;
  }
  if (!payload?.workspaceId) return null;
  if (!payload.tokenId) {
    // The platform only gives a session to an app whose SDK version it has on record, and it forgets the
    // version when a caller leaves it out. One call through the SDK puts it back, so the next token
    // the host hands over has a session to exchange.
    await sdk.retrieveWorkspace().catch(() => undefined);
    return null;
  }

  // Read out here because the narrowing above does not reach into the callback below.
  const { workspaceId, tokenId } = payload;
  // Sent through the SDK's fetch so the call carries the SDK version header.
  const response = await reach('exchange', () =>
    sdk.fetch('/v1/session', {
      method: 'POST',
      // Sent without the session id the SDK would add: the exchange is what spends it.
      headers: {
        [API_KEY_HEADER]: `${workspaceId}/${apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ sessionId: tokenId }),
    }),
  );
  if (!response.ok) {
    // Anything but a refusal is the platform failing, which must not look like an ended session.
    if (response.status >= SERVER_ERROR) {
      throw unavailable('exchange', response.status);
    }
    return null;
  }
  const exchanged = ExchangeResponseSchema.parse(await response.json());
  return { bearer: exchanged.token, expiresAt: exchanged.tokenExpiresAt };
};

const WorkspacePortalSchema = z.object({ portalUrl: z.string().nullish() });

/**
 * The portal domain of the workspace a session token was issued for, or null when it cannot be told.
 * A reload arrives with a token that was already spent, so there is no session to ask with; the
 * token still names its workspace, and the page needs the portal's domain to ask it for a new one.
 */
export const portalUrlForToken = async (token: string): Promise<string | null> => {
  try {
    const apiKey = appApiKey();
    const sdk = await assemblyApi({ apiKey, token });
    const payload = await sdk.getTokenPayload?.();
    if (!payload?.workspaceId) return null;
    // Sent without the session id the SDK would add, which is spent by now.
    const response = await sdk.fetch('/v1/workspaces', {
      headers: { [API_KEY_HEADER]: `${payload.workspaceId}/${apiKey}` },
    });
    if (!response.ok) return null;
    return WorkspacePortalSchema.parse(await response.json()).portalUrl ?? null;
  } catch {
    return null;
  }
};

const verified = new Map<string, { identity: SessionIdentity; until: number }>();

const remember = (bearer: string, identity: SessionIdentity, expiresAt: number) => {
  if (verified.size >= MAX_CACHED_BEARERS) verified.clear();
  verified.set(bearer, {
    identity,
    until: Math.min(Date.now() + VERIFIED_FOR_MS, expiresAt * 1000),
  });
};

/**
 * Who a bearer belongs to, as the platform reports it; null when the platform refuses the bearer.
 * The bearer's own claims are never trusted, because this app cannot check its signature.
 */
export const verifySessionBearer = async (bearer: string | null | undefined): Promise<SessionIdentity | null> => {
  if (!bearer) return null;
  const cached = verified.get(bearer);
  if (cached && cached.until > Date.now()) return cached.identity;
  verified.delete(bearer);

  const response = await reach('verify', () =>
    fetch(`${OpenAPI.BASE.replace(/\/$/, '')}/v1/session/verify`, {
      method: 'GET',
      headers: {
        [API_KEY_HEADER]: appApiKey(),
        [VIEWER_BEARER_HEADER]: bearer,
        [SDK_VERSION_HEADER]: SDK_VERSION,
        accept: 'application/json',
      },
      cache: 'no-store',
    }),
  );
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      code?: unknown;
    } | null;
    if (response.status === UNAUTHORIZED && REJECTION_CODES.has(String(body?.code))) {
      return null;
    }
    // A gateway refusal, a throttle or an outage says nothing about the bearer.
    throw unavailable('verify', response.status);
  }
  const { expiresAt, callerAppId, ...identity } = VerifyResponseSchema.parse(await response.json());
  // The platform also issues bearers to apps calling this one; those name no person and are not a session.
  if (callerAppId || (!identity.internalUserId && !identity.clientId)) {
    return null;
  }
  remember(bearer, identity, expiresAt);
  return identity;
};
