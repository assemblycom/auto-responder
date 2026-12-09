import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_ENDED } from '@/session/constants';

const bridge = vi.hoisted(() => ({ refresh: vi.fn() }));
const configure = vi.hoisted(() => vi.fn());

vi.mock('@assembly-js/app-bridge', () => ({
  AssemblyBridge: { sessionToken: bridge, configure },
}));

const NOW = new Date('2026-12-08T12:00:00Z');
const inSeconds = (seconds: number) => Math.floor(NOW.getTime() / 1000) + seconds;
const SERVER_SESSION = { bearer: 'server-bearer', expiresAt: inSeconds(3600) };
const RENEWED_SESSION = {
  bearer: 'renewed-bearer',
  expiresAt: inSeconds(7200),
};

const fetchMock = vi.fn();

// The module holds the page's session, so each test loads its own copy.
const loadSession = () => import('@/session/browser-session');

const embedInHost = () => vi.stubGlobal('window', { parent: {} });
const openOutsideHost = () => {
  const standalone: { parent?: unknown } = {};
  standalone.parent = standalone;
  vi.stubGlobal('window', standalone);
};

// A server call that answers with the given results in order, recording the bearer of each call.
const serverCall = (...results: unknown[]) => {
  const queue = [...results];
  return vi.fn(async (_bearer: string | null) => queue.shift() ?? 'ok');
};

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ now: NOW });
  fetchMock.mockReset().mockImplementation(async () => Response.json(RENEWED_SESSION));
  bridge.refresh.mockReset().mockResolvedValue({ token: 'host-token' });
  configure.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  embedInHost();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('withSession', () => {
  it('calls the server with the bearer the page was rendered with', async () => {
    const { adoptServerSession, withSession } = await loadSession();
    adoptServerSession(SERVER_SESSION);
    const call = serverCall('messages');

    expect(await withSession(call)).toBe('messages');
    expect(call.mock.calls).toEqual([['server-bearer']]);
    expect(bridge.refresh).not.toHaveBeenCalled();
  });

  it('renews through the host once and calls again when the session has ended', async () => {
    const { adoptServerSession, withSession } = await loadSession();
    adoptServerSession(SERVER_SESSION);
    const call = serverCall(SESSION_ENDED, 'messages');

    expect(await withSession(call)).toBe('messages');
    expect(bridge.refresh).toHaveBeenCalledTimes(1);
    const [path, init] = fetchMock.mock.calls[0];
    expect(path).toBe('/api/session/exchange');
    expect(JSON.parse(init.body)).toEqual({ token: 'host-token' });
    expect(call.mock.calls).toEqual([['server-bearer'], ['renewed-bearer']]);
  });

  it('does not call a third time when the new bearer is also refused', async () => {
    const { adoptServerSession, withSession } = await loadSession();
    adoptServerSession(SERVER_SESSION);
    const call = serverCall(SESSION_ENDED, SESSION_ENDED);

    expect(await withSession(call)).toEqual(SESSION_ENDED);
    expect(call).toHaveBeenCalledTimes(2);
    expect(bridge.refresh).toHaveBeenCalledTimes(1);
  });

  it('reports the ended session when the host cannot provide a token', async () => {
    const { adoptServerSession, withSession } = await loadSession();
    adoptServerSession(SERVER_SESSION);
    bridge.refresh.mockRejectedValue(new Error('no host'));
    const call = serverCall(SESSION_ENDED);

    expect(await withSession(call)).toEqual(SESSION_ENDED);
    expect(call).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // An outage while renewing must stay retryable; telling the user to reopen the app would be wrong.
  it.each([
    ['answers with a server error', async () => Response.json({}, { status: 503 })],
    ['cannot be reached', async () => Promise.reject(new TypeError('fetch failed'))],
  ])('reports a retryable error when the exchange %s', async (_case, reply) => {
    const { adoptServerSession, withSession, SessionRenewalError } = await loadSession();
    adoptServerSession(SERVER_SESSION);
    fetchMock.mockImplementation(reply);
    const call = serverCall(SESSION_ENDED);

    await expect(withSession(call)).rejects.toBeInstanceOf(SessionRenewalError);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("reports the ended session when the platform refuses the host's token", async () => {
    const { adoptServerSession, withSession } = await loadSession();
    adoptServerSession(SERVER_SESSION);
    fetchMock.mockImplementation(async () => Response.json({}, { status: 401 }));

    expect(await withSession(serverCall(SESSION_ENDED))).toEqual(SESSION_ENDED);
  });

  it('does not ask a host for a token when the page is not embedded', async () => {
    const { adoptServerSession, withSession } = await loadSession();
    adoptServerSession(SERVER_SESSION);
    openOutsideHost();

    expect(await withSession(serverCall(SESSION_ENDED))).toEqual(SESSION_ENDED);
    expect(bridge.refresh).not.toHaveBeenCalled();
  });

  it('shares one renewal between calls that fail together', async () => {
    const { adoptServerSession, withSession } = await loadSession();
    adoptServerSession(SERVER_SESSION);
    const first = serverCall(SESSION_ENDED, 'a');
    const second = serverCall(SESSION_ENDED, 'b');

    expect(await Promise.all([withSession(first), withSession(second)])).toEqual(['a', 'b']);
    expect(bridge.refresh).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('session renewal', () => {
  it('gets a new bearer five minutes before the current one expires', async () => {
    const { adoptServerSession, withSession } = await loadSession();
    adoptServerSession(SERVER_SESSION);

    await vi.advanceTimersByTimeAsync(54 * 60_000);
    expect(bridge.refresh).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(bridge.refresh).toHaveBeenCalledTimes(1);

    const call = serverCall('messages');
    await withSession(call);
    expect(call.mock.calls).toEqual([['renewed-bearer']]);
  });

  it('tries again while the bearer still works when a scheduled renewal fails', async () => {
    const { adoptServerSession } = await loadSession();
    adoptServerSession(SERVER_SESSION);
    fetchMock.mockImplementationOnce(async () => Response.json({}, { status: 503 }));

    await vi.advanceTimersByTimeAsync(55 * 60_000);
    expect(bridge.refresh).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(bridge.refresh).toHaveBeenCalledTimes(2);
  });

  it('keeps a newer bearer when the server re-renders with the one it started with', async () => {
    const { adoptServerSession, renewSession, withSession } = await loadSession();
    adoptServerSession(SERVER_SESSION);
    await renewSession();

    adoptServerSession(SERVER_SESSION);
    const call = serverCall('messages');
    await withSession(call);

    expect(call.mock.calls).toEqual([['renewed-bearer']]);
  });

  it('names a custom portal domain to the bridge', async () => {
    const { allowHostOrigin } = await loadSession();

    allowHostOrigin('https://portal.example.com');

    expect(configure).toHaveBeenCalledWith({
      additionalOrigins: ['https://portal.example.com'],
    });
  });
});
