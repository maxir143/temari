import type { Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';

// Dev slots share localhost and cookies ignore ports (RFC 6265 8.5): stack.sh gives each slot its own name so two panels in one browser do not evict each other.
export const SESSION_COOKIE = process.env.TMR_SESSION_COOKIE ?? 'tmr_session';
// Panel only: the landing page has no session cookie and joins the waitlist uncredentialed.
export const DEFAULT_ORIGINS = ['http://localhost:8080'];
const SESSION_MAX_AGE = 12 * 60 * 60;

/** The session cookie is only trusted with a same-site Origin: a browser sends it on cross-site requests too. */
export function requestKey(c: Context, origins: readonly string[]): string | null {
  const authorization = c.req.header('Authorization');
  if (authorization !== undefined) {
    // An explicit credential never falls back to the cookie: a stale or injected header wins.
    return /^Bearer (tmr_\S+)$/.exec(authorization)?.[1] ?? null;
  }

  const origin = c.req.header('Origin');
  if (!origin || !origins.includes(origin)) return null;
  const cookie = getCookie(c, SESSION_COOKIE);
  return cookie?.startsWith('tmr_') ? cookie : null;
}

export function sessionCookieOptions(secure: boolean): NonNullable<Parameters<typeof setCookie>[3]> {
  return {
    httpOnly: true,
    sameSite: 'strict',
    path: '/',
    secure,
    maxAge: SESSION_MAX_AGE,
  };
}

/** A request that carried a session cookie but failed auth proves it stale: expire it so the browser prunes it. */
export function expireStaleSession(c: Context, secure: boolean): void {
  if (getCookie(c, SESSION_COOKIE) !== undefined) {
    setCookie(c, SESSION_COOKIE, '', { ...sessionCookieOptions(secure), maxAge: 0 });
  }
}
