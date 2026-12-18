import { authOtpRequestedV1 } from '@temari/contracts';
import { createDefaultHandlers, decodeSecretsKey, executeCommand, type Db } from '@temari/core';
import { outbox, schema } from '@temari/core/testing';;
import { createTestDb } from '@temari/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app.ts';

const json = { 'Content-Type': 'application/json' };
const account = { name: 'Predovic, Quitzon and Little', country: 'MX', timezone: 'America/Mexico_City' };
const origins = ['http://localhost:8080'];
const landingOrigin = 'http://localhost:8081';
const allowedOrigin = origins[0]!;
const foreignOrigin = 'https://evil.example';
const secretsKey = `${'a'.repeat(43)}=`;
const systemCtx = { accountId: null, actor: { type: 'system', id: 'test_runner' }, correlationId: 'setup' } as const;

type Login = { account_id: string; user_id: string; created: boolean; api_key?: string };

describe('panel session cookie', () => {
  let db: Db;
  let app: ReturnType<typeof createApp>;

  beforeEach(async () => {
    db = await createTestDb();
    app = createApp({
      db,
      web: { origins, secureCookie: false },
      handlers: createDefaultHandlers({ secretsKey: decodeSecretsKey(secretsKey) }),
    });
  });

  const post = (path: string, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
    app.request(path, {
      method: 'POST',
      headers: { ...json, ...headers },
      body: JSON.stringify(body),
    });

  const verify = (email: string, code: string, accountData = account) =>
    post('/v1/commands/auth.otp_verify', { email, code, account: accountData });

  async function otpRequest(email: string): Promise<void> {
    expect((await post('/v1/commands/auth.otp_request', { email })).status).toBe(200);
  }

  async function otpCode(): Promise<string> {
    const events = await db.select().from(outbox);
    const event = events.filter((row) => row.type === 'temari.auth.otp_requested.v1').at(-1);
    return authOtpRequestedV1.data.parse(event?.envelope.data).code;
  }

  async function login(
    email: string,
    session = true,
    accountData = account,
  ): Promise<Response> {
    await executeCommand(db, 'waitlist.join', { email }, systemCtx);
    await otpRequest(email);
    return post('/v1/commands/auth.otp_verify', {
      email,
      code: await otpCode(),
      account: accountData,
      session,
    });
  }

  const sessionHeader = (res: Response): { Cookie: string; Origin: string } => {
    const cookie = res.headers.get('set-cookie')?.split(';')[0];
    expect(cookie).toMatch(/^tmr_session=tmr_/);
    return { Cookie: cookie!, Origin: allowedOrigin };
  };

  const query = (headers: Record<string, string>) =>
    post('/v1/queries/account.me', {}, headers);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('sets an httpOnly session cookie and omits the key from the body', async () => {
    const res = await login('Tyrell16@gmail.com');
    const body = (await res.json()) as Login;

    expect(res.status).toBe(200);
    expect(body).toMatchObject({ created: true, account_id: expect.any(String) });
    expect(body).not.toHaveProperty('api_key');

    const cookie = res.headers.get('set-cookie') ?? '';
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
    expect(cookie).toContain('Path=/');
    expect(cookie).toContain('Max-Age=43200');
    expect(cookie).not.toContain('Secure');
  });

  it('adds Secure to the session cookie over https', async () => {
    const secureApp = createApp({
      db,
      web: { origins, secureCookie: true },
      handlers: createDefaultHandlers({ secretsKey: decodeSecretsKey(secretsKey) }),
    });
    await executeCommand(db, 'waitlist.join', { email: 'Hertha.Collier@hotmail.com' }, systemCtx);
    await otpRequest('Hertha.Collier@hotmail.com');
    const res = await secureApp.request('/v1/commands/auth.otp_verify', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ email: 'Hertha.Collier@hotmail.com', code: await otpCode(), account, session: true }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toContain('Secure');
  });

  it('accepts the cookie only with an allowed Origin and keeps Bearer working without one', async () => {
    const loggedIn = await login('Tyrell16@gmail.com');
    const cookieHeaders = sessionHeader(loggedIn);

    const allowed = await query(cookieHeaders);
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toMatchObject({ account: { name: account.name } });

    const noOrigin: Record<string, string> = { Cookie: cookieHeaders.Cookie };
    const foreign: Record<string, string> = { ...cookieHeaders, Origin: foreignOrigin };
    for (const headers of [noOrigin, foreign]) {
      const rejected = await query(headers);
      expect(rejected.status).toBe(401);
      expect(await rejected.json()).toEqual({ error: 'unauthorized' });
    }

    const bearerLogin = await login('Hertha.Collier@hotmail.com', false);
    const bearer = (await bearerLogin.json() as Login).api_key!;
    expect(bearerLogin.headers.get('set-cookie')).toBeNull();
    const withoutOrigin = await query({ Authorization: `Bearer ${bearer}` });
    expect(withoutOrigin.status).toBe(200);

    const withForeignOrigin = await query({
      Authorization: `Bearer ${bearer}`,
      Origin: foreignOrigin,
    });
    expect(withForeignOrigin.status).toBe(200);
  });

  it('accepts repeated waitlist joins with one stored entry', async () => {
    const body = { email: 'join@example.com' };
    const first = await post('/v1/commands/waitlist.join', body);
    const second = await post('/v1/commands/waitlist.join', {
      ...body, email: 'JOIN@example.com',
    });

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(await first.json()).toEqual({ ok: true });
    expect(await second.json()).toEqual({ ok: true });
    expect(await db.select().from(schema.waitlistEntries)).toHaveLength(1);
  });

  it('expires a stale session cookie on a 401 so the browser prunes it', async () => {
    const res = await query({ Cookie: 'tmr_session=tmr_stale', Origin: allowedOrigin });
    expect(res.status).toBe(401);
    const cleared = res.headers.get('set-cookie') ?? '';
    expect(cleared).toContain('tmr_session=;');
    expect(cleared).toContain('Max-Age=0');
  });

  it('rejects an expired key', async () => {
    const bearerLogin = await login('Tyrell16@gmail.com', false);
    const bearer = (await bearerLogin.json() as Login).api_key!;
    await db.update(schema.apiKeys).set({ expiresAt: new Date(Date.now() - 60_000) });

    const res = await query({ Authorization: `Bearer ${bearer}` });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'unauthorized' });
  });

  it('logout revokes the session key and clears the cookie', async () => {
    const loggedIn = await login('Tyrell16@gmail.com');
    const cookieHeaders = sessionHeader(loggedIn);

    const logout = await post('/v1/commands/auth.logout', {}, cookieHeaders);
    expect(logout.status).toBe(200);
    expect(await logout.json()).toEqual({ ok: true });
    const cleared = logout.headers.get('set-cookie') ?? '';
    expect(cleared).toContain('tmr_session=;');
    expect(cleared).toContain('Max-Age=0');

    const afterLogout = await query(cookieHeaders);
    expect(afterLogout.status).toBe(401);
    const sessionKey = cookieHeaders.Cookie.slice('tmr_session='.length);
    const bearerAfterLogout = await query({ Authorization: `Bearer ${sessionKey}` });
    expect(bearerAfterLogout.status).toBe(401);
    const key = (await db.select().from(schema.apiKeys))
      .find((row) => row.name === 'panel session');
    expect(key?.revokedAt).toBeInstanceOf(Date);
  });

  it('does not let a panel session key mint a permanent API key', async () => {
    const loggedIn = await login('Guadalupe.Rangel@gmail.com');
    const session = await post('/v1/commands/apikey.issue', {
      name: 'from-session', scopes: ['leads:read'],
    }, sessionHeader(loggedIn));
    expect(session.status).toBe(403);
    expect(await session.json()).toEqual({ error: 'forbidden' });

    const bearerLogin = await login('Rogelio.Reyes@gmail.com', false);
    const bearer = (await bearerLogin.json() as Login).api_key!;
    const issued = await post('/v1/commands/apikey.issue', {
      name: 'from-bearer', scopes: ['leads:read'],
    }, { Authorization: `Bearer ${bearer}` });
    expect(issued.status).toBe(200);
  });

  it('sends CORS headers only to allowed origins on preflight', async () => {
    const preflight = (origin: string) => app.request('/v1/queries/account.me', {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'Content-Type',
      },
    });

    const allowed = await preflight(allowedOrigin);
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get('Access-Control-Allow-Origin')).toBe(allowedOrigin);
    expect(allowed.headers.get('Access-Control-Allow-Credentials')).toBe('true');
    expect(allowed.headers.get('Access-Control-Allow-Methods')).toContain('POST');
    expect(allowed.headers.get('Access-Control-Allow-Headers')).toContain('Authorization');

    for (const origin of [foreignOrigin, landingOrigin]) {
      const foreign = await preflight(origin);
      expect(foreign.headers.get('Access-Control-Allow-Origin')).toBeNull();
      expect(foreign.headers.get('Access-Control-Allow-Credentials')).toBeNull();
    }
  });

  it('rejects the cookie on Origin variants and on Referer-only requests', async () => {
    const name = 'Willms - Bruen-Bayer';
    const loggedIn = await login('Leonardo.Kautzer@gmail.com', true, { ...account, name });
    const { Cookie } = sessionHeader(loggedIn);
    const cases: Array<[string, Record<string, string>]> = [
      ['prefix-spoofed Origin', { Cookie, Origin: 'http://localhost:8080.evil.com' }],
      ['uppercase Origin', { Cookie, Origin: 'HTTP://LOCALHOST:8080' }],
      ['trailing-slash Origin', { Cookie, Origin: 'http://localhost:8080/' }],
      ['scheme variant', { Cookie, Origin: 'https://localhost:8080' }],
    ];

    for (const [label, headers] of cases) {
      const res = await query(headers);
      expect(res.status, label).toBe(401);
      expect(res.headers.get('Access-Control-Allow-Origin'), label).toBeNull();
      expect(res.headers.get('Access-Control-Allow-Credentials'), label).toBeNull();
    }
    expect((await query({ Origin: allowedOrigin })).status).toBe(401);
  });

  it('does not reflect foreign origins or send them credentials on real POSTs', async () => {
    const allowed = await query({ Origin: allowedOrigin });
    expect(allowed.headers.get('Access-Control-Allow-Origin')).toBe(allowedOrigin);
    expect(allowed.headers.get('Access-Control-Allow-Credentials')).toBe('true');

    for (const origin of [
      foreignOrigin,
      'http://localhost:8080.evil.com',
      'null',
      'HTTP://LOCALHOST:8080',
      `${allowedOrigin}/`,
    ]) {
      const res = await query({ Origin: origin });
      expect(res.headers.get('Access-Control-Allow-Origin'), origin).toBeNull();
      expect(res.headers.get('Access-Control-Allow-Credentials'), origin).toBeNull();
    }
  });

  it('rejects a malformed Authorization header instead of falling back to the cookie', async () => {
    const cookieName = "Cormier - O'Reilly";
    const bearerName = 'Blanda, Greenfelder and Wilderman';
    const cookieLogin = await login('Kolby_Goldner28@gmail.com', true, { ...account, name: cookieName });
    const { Cookie, Origin } = sessionHeader(cookieLogin);
    const bearerLogin = await login('Hailey.Von44@yahoo.com', false, { ...account, name: bearerName });
    const rawKey = (await bearerLogin.json() as Login).api_key!;

    const fallback = await query({ Cookie, Origin, Authorization: 'Bearer not-a-key' });
    expect(fallback.status).toBe(401);
    expect(await fallback.json()).toEqual({ error: 'unauthorized' });

    const otherScheme = await query({ Cookie, Origin, Authorization: 'Basic not-a-key' });
    expect(otherScheme.status).toBe(401);
    expect(await otherScheme.json()).toEqual({ error: 'unauthorized' });

    const bearerWins = await query({ Cookie, Origin, Authorization: `Bearer ${rawKey}` });
    expect(bearerWins.status).toBe(200);
    expect(await bearerWins.json()).toMatchObject({ account: { name: bearerName } });

    expect((await query({ Authorization: 'Bearer not-a-key', Origin })).status).toBe(401);
    expect((await query({ Cookie, Origin, Authorization: '' })).status).toBe(401);

    const write = await post('/v1/commands/auth.logout', {}, {
      Cookie, Origin, Authorization: 'Bearer not-a-key',
    });
    expect(write.status).toBe(401);
    expect((await query({ Cookie, Origin })).status).toBe(200);
  });

  it('keeps the session key out of the JSON body and console logs', async () => {
    const logs = [
      vi.spyOn(console, 'log'),
      vi.spyOn(console, 'info'),
      vi.spyOn(console, 'warn'),
      vi.spyOn(console, 'error'),
    ];
    const res = await login('Skye_Schuster@gmail.com', true, {
      ...account,
      name: 'Murphy, Schmitt and Mosciski',
    });
    const key = /^tmr_session=(tmr_[^\s;]+)/.exec(res.headers.get('set-cookie') ?? '')?.[1];
    expect(key).toMatch(/^tmr_/);

    const body = await res.text();
    expect(body).not.toContain(key!);
    expect(body).not.toContain('api_key');
    expect(JSON.stringify(logs.map((log) => log.mock.calls))).not.toContain(key!);
  });

});
