import * as crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  exchangeSessionToken,
  portalUrlForToken,
  SessionUnavailableError,
  verifySessionBearer,
} from '@/session/platform-session';

// The platform's shared session-token fixtures: one payload, `{ workspaceId, tokenId }`, sealed in
// both formats with VECTOR_API_KEY.
const VECTOR_API_KEY = 'test-api-key-for-vectors';
const AUTHENTICATED_TOKEN =
  'v2.ruSJRsUEiGXrBb1H_jiloF8rE0gYTPy5_EQ8tiIZsOmmNodfd1zVTlJcunS_PI0R9EeBHxnodmvjjVTrBxWTYS89pdznKivoIJ92IwMlVKoIhLMY2zg';
const LEGACY_TOKEN =
  '276cf423178244239b7168f5969fef5240f50ef1c7d072c4087a842b7c7fbb8488512d39dc1470a2bc3a71ae4e029b1428dba94adbec595f4814aa41bc4b8e3e640068d77e115289392ad6749de2f671';
const VECTOR_WORKSPACE_ID = 'ws_fixture123';
const VECTOR_TOKEN_ID = 'tok_fixture456';
const EXCHANGED = { token: 'bearer-1', tokenExpiresAt: 1_900_000_000 };
const VERIFIED = {
  workspaceId: VECTOR_WORKSPACE_ID,
  internalUserId: 'iu-1',
  expiresAt: 1_900_000_000,
};

// Seals a payload the way the platform did before tokens carried a session.
const sealLegacyToken = (payload: Record<string, string>) => {
  const key = crypto.createHmac('sha256', VECTOR_API_KEY).digest('hex').slice(0, 32);
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-128-cbc', Buffer.from(key, 'hex'), iv);
  return Buffer.concat([iv, cipher.update(JSON.stringify(payload), 'utf-8'), cipher.final()]).toString('hex');
};

const fetchMock = vi.fn();

const platformReplies = (status: number, body: unknown) =>
  fetchMock.mockImplementation(async () => Response.json(body, { status }));

let bearers = 0;
// Each test verifies its own bearer, because a verified one is remembered for a minute.
const newBearer = () => `bearer-${++bearers}`;

beforeEach(() => {
  vi.stubEnv('ASSEMBLY_API_KEY', VECTOR_API_KEY);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  fetchMock.mockReset();
  platformReplies(200, EXCHANGED);
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('exchangeSessionToken', () => {
  it.each([
    ['tamper-proof', AUTHENTICATED_TOKEN],
    ['legacy', LEGACY_TOKEN],
  ])('spends the session of a %s token for a bearer', async (_format, token) => {
    const session = await exchangeSessionToken(token);

    expect(session).toEqual({
      bearer: EXCHANGED.token,
      expiresAt: EXCHANGED.tokenExpiresAt,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toMatch(/\/v1\/session$/);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ sessionId: VECTOR_TOKEN_ID });
    const headers = new Headers(init.headers);
    // The session id is the thing being spent, so it is not also sent as a credential.
    expect(headers.get('x-api-key')).toBe(`${VECTOR_WORKSPACE_ID}/${VECTOR_API_KEY}`);
    expect(headers.get('x-assembly-sdk-version')).toBeTruthy();
  });

  it('starts no session for an altered token, without calling the platform', async () => {
    const lastChar = AUTHENTICATED_TOKEN.slice(-1);
    const altered = AUTHENTICATED_TOKEN.slice(0, -1) + (lastChar === 'A' ? 'B' : 'A');

    expect(await exchangeSessionToken(altered)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([400, 401, 403, 409])('starts no session when the platform refuses the exchange with %i', async (status) => {
    platformReplies(status, { message: 'already exchanged' });

    expect(await exchangeSessionToken(AUTHENTICATED_TOKEN)).toBeNull();
  });

  it('does not report a platform outage as a refused token', async () => {
    platformReplies(502, { message: 'bad gateway' });

    await expect(exchangeSessionToken(AUTHENTICATED_TOKEN)).rejects.toBeInstanceOf(SessionUnavailableError);
  });

  it('refuses a token with no session, after one keyed call that tells the platform the SDK version', async () => {
    const sessionlessToken = sealLegacyToken({
      workspaceId: VECTOR_WORKSPACE_ID,
      internalUserId: 'iu-1',
    });

    expect(await exchangeSessionToken(sessionlessToken)).toBeNull();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).not.toMatch(/\/v1\/session$/);
    const headers = new Headers(init.headers);
    expect(headers.get('x-api-key')).toContain(VECTOR_API_KEY);
    expect(headers.get('x-assembly-sdk-version')).toBeTruthy();
  });
});

describe('verifySessionBearer', () => {
  it('asks the platform who the bearer belongs to, with the app key alone', async () => {
    platformReplies(200, VERIFIED);
    const bearer = newBearer();

    expect(await verifySessionBearer(bearer)).toEqual({
      workspaceId: VECTOR_WORKSPACE_ID,
      internalUserId: 'iu-1',
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toMatch(/\/v1\/session\/verify$/);
    const headers = new Headers(init.headers);
    expect(headers.get('x-api-key')).toBe(VECTOR_API_KEY);
    expect(headers.get('x-assembly-viewer-bearer')).toBe(bearer);
    expect(headers.get('x-assembly-sdk-version')).toBeTruthy();
  });

  it('does not ask again within a minute', async () => {
    platformReplies(200, VERIFIED);
    const bearer = newBearer();

    await verifySessionBearer(bearer);
    await verifySessionBearer(bearer);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('has no session without a bearer, without calling the platform', async () => {
    expect(await verifySessionBearer(null)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['invalid_token', 'token_expired'])('has no session when the platform refuses the bearer as %s', async (code) => {
    platformReplies(401, { code });

    expect(await verifySessionBearer(newBearer())).toBeNull();
  });

  // A key the gateway does not know is refused with a 401 that is not about the bearer. Treating
  // that as an ended session would hide a misconfigured key behind an endless reload.
  it('reports a request the platform never answered as the platform failing', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));

    await expect(exchangeSessionToken(AUTHENTICATED_TOKEN)).rejects.toBeInstanceOf(SessionUnavailableError);
    await expect(verifySessionBearer(newBearer())).rejects.toBeInstanceOf(SessionUnavailableError);
  });

  it.each([
    [401, { message: 'Unauthorized' }],
    [403, { message: 'Forbidden' }],
    [429, { message: 'Too many requests' }],
    [500, { code: 'request_failed' }],
  ])('reports a %i that is not about the bearer as the platform failing, and logs it', async (status, body) => {
    platformReplies(status, body);

    await expect(verifySessionBearer(newBearer())).rejects.toBeInstanceOf(SessionUnavailableError);
    expect(console.error).toHaveBeenCalledWith('Session verify failed', {
      status,
    });
  });

  it('refuses a bearer the platform issued to another app', async () => {
    platformReplies(200, { ...VERIFIED, callerAppId: 'app-2' });

    expect(await verifySessionBearer(newBearer())).toBeNull();
  });

  it('refuses a bearer that names no person', async () => {
    platformReplies(200, {
      workspaceId: VECTOR_WORKSPACE_ID,
      expiresAt: VERIFIED.expiresAt,
    });

    expect(await verifySessionBearer(newBearer())).toBeNull();
  });
});

describe('portalUrlForToken', () => {
  it('finds the portal of a spent token with the app key alone', async () => {
    platformReplies(200, { portalUrl: 'https://portal.example.com' });

    expect(await portalUrlForToken(AUTHENTICATED_TOKEN)).toBe('https://portal.example.com');
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toMatch(/\/v1\/workspaces$/);
    expect(new Headers(init.headers).get('x-api-key')).toBe(`${VECTOR_WORKSPACE_ID}/${VECTOR_API_KEY}`);
  });

  it('names no portal for a token this app did not issue, without calling the platform', async () => {
    expect(await portalUrlForToken('not-a-token')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('names no portal when the platform cannot be reached', async () => {
    platformReplies(503, {});

    expect(await portalUrlForToken(AUTHENTICATED_TOKEN)).toBeNull();
  });
});
