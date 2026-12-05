import {
  createGmailOAuthState,
  GMAIL_OAUTH_SCOPES,
  verifyGmailOAuthState,
} from '@temari/adapters';
import { authOtpRequestedV1 } from '@temari/contracts';
import { executeCommand } from '@temari/core';
import { decryptSecret, schema } from '@temari/core/testing';;
import { createTestDb } from '@temari/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.ts';

const CLIENT_ID = 'google-client-id';
const CLIENT_SECRET = 'google-client-secret';
const PUBLIC_URL = 'http://localhost:3000';
const SECRETS_KEY = `${'a'.repeat(43)}=`;
const EMAIL = 'broker@temari.local';
const MAILBOX = 'broker@gmail.com';
const account = { name: 'Test broker', country: 'MX', timezone: 'America/Mexico_City' };
const json = { 'Content-Type': 'application/json' };
const systemCtx = { accountId: null, actor: { type: 'system', id: 'test_runner' }, correlationId: 'setup' } as const;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('Gmail connect', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: ReturnType<typeof createApp>;
  let apiKey: string;
  let accountId: string;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    db = await createTestDb();
    fetchMock = vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
      const url = String(input);
      if (url.includes('oauth2.googleapis.com/token')) {
        return jsonResponse({
          access_token: 'google-access-token', refresh_token: 'google-refresh-token',
          expires_in: 3600,
        });
      }
      if (url.includes('/gmail/v1/users/me/profile')) {
        return jsonResponse({ emailAddress: MAILBOX, historyId: 'history-1' });
      }
      throw new Error('unexpected Gmail call');
    });
    app = createApp({
      db,
      gmail: {
        clientId: CLIENT_ID,
        clientSecret: CLIENT_SECRET,
        publicUrl: PUBLIC_URL,
        secretsKey: SECRETS_KEY,
        fetchImpl: fetchMock as unknown as typeof fetch,
      },
    });

    await executeCommand(db, 'waitlist.join', { email: EMAIL }, systemCtx);
    expect((await app.request('/v1/commands/auth.otp_request', {
      method: 'POST', headers: json, body: JSON.stringify({ email: EMAIL }),
    })).status).toBe(200);
    const [otp] = await db.select().from(schema.outbox);
    const code = authOtpRequestedV1.data.parse(otp?.envelope.data).code;
    const verified = await app.request('/v1/commands/auth.otp_verify', {
      method: 'POST', headers: json,
      body: JSON.stringify({ email: EMAIL, code, account }),
    });
    const signup = (await verified.json()) as { api_key: string; account_id: string };
    apiKey = signup.api_key;
    accountId = signup.account_id;
  });

  afterEach(() => vi.restoreAllMocks());

  function start(authorization: string = `Bearer ${apiKey}`) {
    return app.request('/v1/connect/gmail/start', {
      method: 'POST', headers: authorization ? { Authorization: authorization } : {},
    });
  }

  async function startState(): Promise<string> {
    const response = await start();
    expect(response.status).toBe(200);
    const { url } = (await response.json()) as { url: string };
    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname)
      .toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(parsed.searchParams.entries())).toMatchObject({
      client_id: CLIENT_ID,
      redirect_uri: `${PUBLIC_URL}/v1/connect/gmail/callback`,
      scope: GMAIL_OAUTH_SCOPES,
      response_type: 'code',
      access_type: 'offline',
      prompt: 'consent',
    });
    return parsed.searchParams.get('state')!;
  }

  function callback(state: string) {
    return app.request(
      `/v1/connect/gmail/callback?code=auth-code&state=${encodeURIComponent(state)}`,
    );
  }

  it('binds the signed state to the account and key', async () => {
    const state = await startState();
    const [row] = await db.select().from(schema.apiKeys);
    expect(verifyGmailOAuthState(state, SECRETS_KEY)).toMatchObject({
      account_id: accountId, api_key_id: row?.id,
    });
  });

  it('requires a bearer key with connections:write', async () => {
    expect((await start('')).status).toBe(401);
    const issued = await app.request('/v1/commands/apikey.issue', {
      method: 'POST', headers: { ...json, Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ name: 'readonly', scopes: ['leads:read'] }),
    });
    const { api_key } = (await issued.json()) as { api_key: string };
    const forbidden = await start(`Bearer ${api_key}`);
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toEqual({ error: 'forbidden' });
  });

  it('links the mailbox with encrypted tokens and the profile cursor, idempotently', async () => {
    const response = await callback(await startState());
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('Mailbox connected.');

    const [connection] = await db.select().from(schema.connections);
    expect(connection).toMatchObject({
      accountId, source: 'gmail', externalRef: MAILBOX, cursor: 'history-1', status: 'active',
    });
    const credentials = JSON.parse(decryptSecret(connection!.credentials!, SECRETS_KEY));
    expect(credentials).toMatchObject({
      access_token: 'google-access-token', refresh_token: 'google-refresh-token',
    });
    expect(credentials.expires_at).toBeGreaterThan(Date.now());
    expect(connection!.credentials).not.toContain('google-access-token');

    expect((await callback(await startState())).status).toBe(200);
    expect(await db.select().from(schema.connections)).toHaveLength(1);
  });

  it('reactivates a disabled mailbox on a fresh connect', async () => {
    expect((await callback(await startState())).status).toBe(200);
    await db.update(schema.connections).set({ status: 'disabled' });

    expect((await callback(await startState())).status).toBe(200);
    expect((await db.select().from(schema.connections))[0]?.status).toBe('active');
  });

  it('rejects a reused, tampered, expired or cancelled callback without linking', async () => {
    const state = await startState();
    expect((await callback(state)).status).toBe(200);
    const calls = fetchMock.mock.calls.length;

    const tampered = `${state.slice(0, -1)}${state.endsWith('A') ? 'B' : 'A'}`;
    const expired = createGmailOAuthState({
      accountId, apiKeyId: 'key-1', secretsKey: SECRETS_KEY,
      now: Date.now() - 11 * 60 * 1000,
    });
    for (const response of [
      await callback(state),
      await callback(tampered),
      await callback(expired),
      await app.request('/v1/connect/gmail/callback?error=access_denied&state=ignored'),
    ]) {
      expect(response.status).toBe(400);
      const body = await response.text();
      expect(body).toContain('We could not connect Gmail.');
      expect(body).not.toContain('auth-code');
      expect(body).not.toContain(state);
    }
    expect(fetchMock.mock.calls).toHaveLength(calls);
    expect(await db.select().from(schema.connections)).toHaveLength(1);
  });

  it('rejects a callback whose starting key was revoked or names another account', async () => {
    const state = await startState();
    const verified = verifyGmailOAuthState(state, SECRETS_KEY)!;
    await app.request('/v1/commands/apikey.revoke', {
      method: 'POST', headers: { ...json, Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ api_key_id: verified.api_key_id }),
    });
    expect((await callback(state)).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();

    const [row] = await db.select().from(schema.apiKeys);
    const other = createGmailOAuthState({
      accountId: '018f0000-0000-7000-8000-00000000000b',
      apiKeyId: row!.id, secretsKey: SECRETS_KEY,
    });
    expect((await callback(other)).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await db.select().from(schema.connections)).toEqual([]);
  });

  it('hides provider errors and never logs tokens, code or state', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const state = await startState();
    fetchMock.mockImplementation(async () => jsonResponse({
      error: 'invalid_request', error_description: `bad code auth-code ${CLIENT_SECRET}`,
    }, 400));

    const response = await callback(state);
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain('auth-code');
    const logged = log.mock.calls.map((call) => call.map(String).join(' ')).join(' ');
    for (const secret of ['auth-code', state, 'google-access-token', CLIENT_SECRET]) {
      expect(logged).not.toContain(secret);
    }
  });

  it('answers 503 when Google connect env is missing', async () => {
    const unconfigured = createApp({ db, gmail: { clientId: CLIENT_ID } });

    const startResponse = await unconfigured.request('/v1/connect/gmail/start', {
      method: 'POST', headers: { Authorization: `Bearer ${apiKey}` },
    });
    const callbackResponse = await unconfigured.request(
      '/v1/connect/gmail/callback?code=x&state=y',
    );

    expect(await startResponse.json()).toEqual({ error: 'gmail_not_configured' });
    expect(startResponse.status).toBe(503);
    expect(await callbackResponse.json()).toEqual({ error: 'gmail_not_configured' });
    expect(callbackResponse.status).toBe(503);
  });
});
