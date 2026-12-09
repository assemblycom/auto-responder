import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { exchangeSessionToken, SessionUnavailableError } from '@/session/platform-session';

const ExchangeRequestSchema = z.object({ token: z.string().min(1) });

// The browser gets a new session token from the host and trades it here for a bearer, to renew a
// session before or after the current bearer ends.
export const exchangeSession = async (request: NextRequest) => {
  const body = ExchangeRequestSchema.safeParse(await request.json().catch(() => null));
  if (!body.success) {
    return NextResponse.json({ message: 'Please provide a valid token' }, { status: 400 });
  }
  try {
    const session = await exchangeSessionToken(body.data.token);
    if (!session) {
      return NextResponse.json({ message: 'Session expired' }, { status: 401 });
    }
    return NextResponse.json(session, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error: unknown) {
    if (error instanceof SessionUnavailableError) {
      return NextResponse.json({ message: error.message }, { status: 503 });
    }
    throw error;
  }
};
