import { createOutlookOAuthState, verifyOutlookOAuthState } from '@temari/adapters';
import { authOtpRequestedV1 } from '@temari/contracts';
import { executeCommand } from '@temari/core';
import { schema } from '@temari/core/testing';;
import { createTestDb } from '@temari/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.ts';

const CLIENT_ID = 'microsoft-client-id';
const CLIENT_SECRET = 'microsoft-client-secret';
const PUBLIC_URL = 'http://localhost:3000';
const SECRETS_KEY = `${'a'.repeat(43)}=`;
const EMAIL = 'broker@temari.local';
const MAILBOX = 'broker@outlook.com';
const account = { name: 'Test broker', country: 'MX', timezone: 'America/Mexico_City' };
const json = { 'Content-Type': 'application/json' };
const systemCtx = { accountId: null, actor: { type: 'system', id: 'test_runner' }, correlationId: 'setup' } as const;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('Outlook connect', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: ReturnType<typeof createApp>;
  let apiKey: string;
  let accountId: string;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    db = await createTestDb();
    fetchMock = vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
      const url = String(input);
      if (url.includes('login.microsoftonline.com')) {
        return jsonResponse({
          access_token: 'outlook-access-token', refresh_token: 'outlook-refresh-token',
          expires_in: 3600,
        });
      }
      if (url.includes('graph.microsoft.com')) {
        return jsonResponse({
          mail: MAILBOX, userPrincipalName: 'broker@temari.onmicrosoft.com',
        });
      }
      throw new Error('unexpected provider call');
    });
    app = createApp({
      db,
      outlook: {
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
    return app.request('/v1/connect/outlook/start', {
      method: 'POST', headers: authorization ? { Authorization: authorization } : {},
    });
  }

  async function startState(): Promise<string> {
    const response = await start();
    expect(response.status).toBe(200);
    const { url } = (await response.json()) as { url: string };
    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname)
      .toBe('https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
    expect(Object.fromEntries(parsed.searchParams.entries())).toMatchObject({
      client_id: CLIENT_ID,
      redirect_uri: `${PUBLIC_URL}/v1/connect/outlook/callback`,
      response_mode: 'query',
      response_type: 'code',
    });
    return parsed.searchParams.get('state')!;
  }

  function callback(state: string) {
    return app.request(
      `/v1/connect/outlook/callback?code=auth-code&state=${encodeURIComponent(state)}`,
    );
  }

  it('rejects a replayed nonce with an error page and no provider calls', async () => {
    const state = await startState();
    const first = await callback(state);
    expect(first.status).toBe(200);
    expect(await first.text()).toContain('Mailbox connected.');
    expect(await db.select().from(schema.connections)).toMatchObject([{
      accountId, source: 'outlook', externalRef: MAILBOX, status: 'active',
    }]);
    const graphCalls = fetchMock.mock.calls.length;

    const replay = await callback(state);

    expect(replay.status).toBe(400);
    expect(replay.headers.get('content-type')).toContain('text/html');
    const body = await replay.text();
    expect(body).toContain('We could not connect Outlook.');
    expect(body).not.toContain('auth-code');
    expect(body).not.toContain(state);
    expect(fetchMock.mock.calls).toHaveLength(graphCalls);
    expect(await db.select().from(schema.connections)).toHaveLength(1);
  });

  it('rejects a revoked or insufficient starting key with an error page', async () => {
    const state = await startState();
    const issued = await app.request('/v1/commands/apikey.issue', {
      method: 'POST', headers: { ...json, Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ name: 'readonly', scopes: ['leads:read'] }),
    });
    expect(issued.status).toBe(200);
    const { api_key, api_key_id: readOnlyId } = (await issued.json()) as {
      api_key: string; api_key_id: string;
    };
    expect((await start(`Bearer ${api_key}`)).status).toBe(403);

    const { api_key_id } = verifyOutlookOAuthState(state, SECRETS_KEY)!;
    const revoked = await app.request('/v1/commands/apikey.revoke', {
      method: 'POST', headers: { ...json, Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ api_key_id }),
    });
    expect(revoked.status).toBe(200);

    const revokedCallback = await callback(state);
    expect(revokedCallback.status).toBe(400);
    expect(await revokedCallback.text()).toContain('We could not connect Outlook.');
    expect(fetchMock).not.toHaveBeenCalled();

    const readOnlyState = createOutlookOAuthState({
      accountId, apiKeyId: readOnlyId, secretsKey: SECRETS_KEY,
    });
    const readOnlyCallback = await callback(readOnlyState);
    expect(readOnlyCallback.status).toBe(400);
    expect(await readOnlyCallback.text()).toContain('We could not connect Outlook.');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await db.select().from(schema.connections)).toEqual([]);
  });

  it('answers 503 when Microsoft connect config is missing', async () => {
    // server.ts fills this config from MICROSOFT_CLIENT_ID / MICROSOFT_CLIENT_SECRET.
    const unconfigured = createApp({ db, outlook: { clientId: CLIENT_ID } });

    const startResponse = await unconfigured.request('/v1/connect/outlook/start', {
      method: 'POST', headers: { Authorization: `Bearer ${apiKey}` },
    });
    const callbackResponse = await unconfigured.request(
      '/v1/connect/outlook/callback?code=x&state=y',
    );

    expect(startResponse.status).toBe(503);
    expect(await startResponse.json()).toEqual({ error: 'outlook_not_configured' });
    expect(callbackResponse.status).toBe(503);
    expect(await callbackResponse.json()).toEqual({ error: 'outlook_not_configured' });
  });
});
