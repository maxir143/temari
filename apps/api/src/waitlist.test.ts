import { authOtpRequestedV1 } from '@temari/contracts';
import { createDefaultHandlers, decodeSecretsKey, type Db } from '@temari/core';
import { outbox, schema } from '@temari/core/testing';;
import { createTestDb } from '@temari/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app.ts';

const json = { 'Content-Type': 'application/json' };
const account = { name: 'Review broker', country: 'MX', timezone: 'America/Mexico_City' };
const origins = ['http://localhost:8080'];
const landingOrigin = 'http://localhost:8081';

type Signup = { api_key?: string; user_id: string; created: boolean };

describe('waitlist over HTTP', () => {
  let db: Db;
  let app: ReturnType<typeof createApp>;

  beforeEach(async () => {
    db = await createTestDb();
    app = createApp({
      db,
      web: { origins },
      handlers: createDefaultHandlers({ secretsKey: decodeSecretsKey(process.env.SECRETS_KEY) }),
    });
  });

  const post = (path: string, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
    app.request(path, {
      method: 'POST',
      headers: { ...json, ...headers },
      body: JSON.stringify(body),
    });

  const join = (body: Record<string, unknown>, headers?: Record<string, string>) =>
    post('/v1/commands/waitlist.join', body, headers);

  async function otpRequest(email: string): Promise<void> {
    expect((await post('/v1/commands/auth.otp_request', { email })).status).toBe(200);
  }

  async function otpCode(): Promise<string> {
    const events = await db.select().from(outbox);
    const event = events.filter((row) => row.type === 'temari.auth.otp_requested.v1').at(-1);
    return authOtpRequestedV1.data.parse(event?.envelope.data).code;
  }

  it('answers repeated joins identically without changing or revealing the stored entry', async () => {
    const first = await join({ email: 'dup@example.com' });
    const second = await join({ email: ' DUP@EXAMPLE.COM ' });

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(await first.json()).toEqual({ ok: true });
    expect(await second.json()).toEqual({ ok: true });

    const entries = await db.select().from(schema.waitlistEntries);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ email: 'dup@example.com' });
  });

  it('rejects oversized and invalid join input', async () => {
    const invalid = [
      { email: `${'a'.repeat(250)}@example.com` },
      { email: 'not-an-email' },
    ];
    for (const body of invalid) {
      const res = await join(body);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: 'invalid_input' });
    }
    expect(await db.select().from(schema.waitlistEntries)).toEqual([]);

    const valid = await join({ email: 'limits@example.com' });
    expect(valid.status).toBe(200);
  });

  it('returns forbidden for an existing user with zero memberships', async () => {
    const email = 'known@example.com';
    await otpRequest(email);
    const signup = await post('/v1/commands/auth.otp_verify', {
      email, code: await otpCode(), account,
    });
    expect(signup.status).toBe(200);
    const { user_id } = await signup.json() as Signup;

    await db.delete(schema.memberships);
    await otpRequest(email);
    const res = await post('/v1/commands/auth.otp_verify', {
      email, code: await otpCode(),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'forbidden' });
    expect((await db.select().from(schema.users)).map((row) => row.id)).toEqual([user_id]);
  });

  it('returns 404 for the removed waitlist.approve route', async () => {
    const anonymous = await post('/v1/commands/waitlist.approve', { email: 'nobody@example.com' });
    expect(anonymous.status).toBe(404);

    const email = 'owner@example.com';
    await otpRequest(email);
    const login = await post('/v1/commands/auth.otp_verify', {
      email, code: await otpCode(), account,
    });
    const key = (await login.json() as Signup).api_key!;

    const authenticated = await post('/v1/commands/waitlist.approve', {
      email: 'nobody@example.com',
    }, { Authorization: `Bearer ${key}` });
    expect(authenticated.status).toBe(404);
  });

  it('allows the landing origin on waitlist.join without credentials', async () => {
    const preflight = await app.request('/v1/commands/waitlist.join', {
      method: 'OPTIONS',
      headers: {
        Origin: landingOrigin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'Content-Type',
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(preflight.headers.get('Access-Control-Allow-Credentials')).toBeNull();

    const joined = await join({ email: 'landing@example.com' }, {
      Origin: landingOrigin,
    });
    expect(joined.status).toBe(200);
    expect(joined.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(joined.headers.get('Access-Control-Allow-Credentials')).toBeNull();

    const auth = await post('/v1/commands/auth.otp_request', { email: 'otp@example.com' }, {
      Origin: landingOrigin,
    });
    expect(auth.status).toBe(200);
    expect(auth.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('counts public rate limits per command, so joins cannot lock out OTP', async () => {
    for (let i = 0; i < 10; i += 1) {
      expect((await join({ email: `flood${i}@example.com` })).status).toBe(200);
    }
    const blocked = await join({ email: 'flood-11@example.com' });
    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toEqual({ error: 'rate_limited' });

    const otp = await post('/v1/commands/auth.otp_request', { email: 'login@example.com' });
    expect(otp.status).toBe(200);
  });

  it('never falls back to the session cookie on a malformed Authorization header', async () => {
    const email = 'session@example.com';
    await otpRequest(email);
    const login = await post('/v1/commands/auth.otp_verify', {
      email, code: await otpCode(), account, session: true,
    });
    expect(login.status).toBe(200);
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const headers = { Cookie: cookie, Origin: origins[0]! };

    expect((await post('/v1/queries/account.me', {}, headers)).status).toBe(200);
    for (const authorization of ['Bearer not-a-key', 'Basic not-a-key', '']) {
      const bad = await post('/v1/queries/account.me', {}, { ...headers, Authorization: authorization });
      expect(bad.status).toBe(401);
      expect(await bad.json()).toEqual({ error: 'unauthorized' });
    }

    const logout = await post('/v1/commands/auth.logout', {}, {
      ...headers, Authorization: 'Bearer not-a-key',
    });
    expect(logout.status).toBe(401);
    expect((await post('/v1/queries/account.me', {}, headers)).status).toBe(200);

    const publicJoin = await join({ email: 'ambient@example.com' }, {
      Authorization: 'Bearer not-a-key',
    });
    expect(publicJoin.status).toBe(200);
  });
});
