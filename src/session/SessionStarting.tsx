'use client';

import { useEffect, useState } from 'react';
import { allowHostOrigin, requestHostToken } from '@/session/browser-session';
import { MAX_SESSION_RETRIES, SESSION_RETRY_QUERY_PARAM, TOKEN_QUERY_PARAM } from '@/session/constants';

/**
 * Rendered in place of a page that was requested without a live session: a reload arrives with a
 * token that was already spent. The host supplies a new one and the page loads again with it; the
 * message only shows when there is no host, or the new token did not start a session either.
 */
export const SessionStarting = ({ retries, portalUrl }: { retries: number; portalUrl?: string | null }) => {
  const exhausted = retries >= MAX_SESSION_RETRIES;
  const [failed, setFailed] = useState(exhausted);

  useEffect(() => {
    if (exhausted) return;
    let mounted = true;
    if (portalUrl) allowHostOrigin(portalUrl);
    void requestHostToken().then((token) => {
      if (!mounted) return;
      if (!token) return setFailed(true);
      const url = new URL(window.location.href);
      url.searchParams.set(TOKEN_QUERY_PARAM, token);
      url.searchParams.set(SESSION_RETRY_QUERY_PARAM, String(retries + 1));
      window.location.replace(url.toString());
    });
    return () => {
      mounted = false;
    };
  }, [exhausted, retries, portalUrl]);

  return failed ? (
    <p style={{ padding: '4rem 1.5rem', textAlign: 'center' }}>
      This page could not be opened. Open it again from your workspace.
    </p>
  ) : null;
};
