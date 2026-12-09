'use client';

import { useEffect } from 'react';
import { adoptServerSession, allowHostOrigin, BrowserSession } from '@/session/browser-session';
import { SESSION_RETRY_QUERY_PARAM } from '@/session/constants';

/**
 * Hands the browser the bearer the server rendered this page with. Every call to this app is sent
 * with it, and a new one is fetched through the host before it expires.
 */
export const SessionBridge = ({ session, portalUrl }: { session: BrowserSession; portalUrl?: string | null }) => {
  // Done while rendering, not in an effect: another part of the page can call the server from its own effect first.
  if (typeof window !== 'undefined') adoptServerSession(session);

  useEffect(() => {
    if (portalUrl) allowHostOrigin(portalUrl);
  }, [portalUrl]);

  useEffect(() => {
    // A later reload must start its retry count again. The spent token stays: it is no longer a
    // credential, and a reload uses it to find which portal to ask for a new one.
    const url = new URL(window.location.href);
    if (!url.searchParams.has(SESSION_RETRY_QUERY_PARAM)) return;
    url.searchParams.delete(SESSION_RETRY_QUERY_PARAM);
    window.history.replaceState(window.history.state, '', url.toString());
  }, []);

  return null;
};
