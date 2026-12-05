import {
  createMetaOAuthState,
  GRAPH_VERSION,
  META_OAUTH_SCOPES,
  verifyMetaOAuthState,
} from '@temari/adapters';
import { authOtpRequestedV1, connectionMetaPageLinkedV1 } from '@temari/contracts';
import { executeCommand, newId } from '@temari/core';
import { decryptSecret, encryptSecret, schema } from '@temari/core/testing';;
import { createTestDb } from '@temari/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.ts';

const APP_ID = 'meta-app-id';
const APP_SECRET = 'meta-app-secret';
const PUBLIC_URL = 'http://localhost:3000';
const SECRETS_KEY = `${'a'.repeat(43)}=`; // 32 bytes, base64
const EMAIL = 'broker@temari.local';
const account = { name: 'Test broker', country: 'MX', timezone: 'America/Mexico_City' };
const json = { 'Content-Type': 'application/json' };
const systemCtx = { accountId: null, actor: { type: 'system', id: 'test_runner' }, correlationId: 'setup' } as const;
const PAGE_1 = { id: 'page-1', name: 'First page', access_token: 'page-token-1' };
const PAGE_2 = { id: 'page-2', name: 'Second page', access_token: 'page-token-2' };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('Meta connect', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: ReturnType<typeof createApp>;
  let apiKey: string;
  let accountId: string;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    db = await createTestDb();
    fetchMock = vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/oauth/access_token')) {
        return jsonResponse({ access_token: url.includes('fb_exchange_token') ? 'long' : 'short' });
      }
      if (url.includes('/me/accounts')) {
        return url.includes('after=next')
          ? jsonResponse({ data: [PAGE_2] })
          : jsonResponse({
            data: [PAGE_1],
            paging: { next: `https://graph.facebook.com/${GRAPH_VERSION}/me/accounts?after=next` },
          });
      }
      throw new Error('unexpected graph call');
    });
    app = createApp({
      db,
      meta: {
        appId: APP_ID,
        appSecret: APP_SECRET,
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
      method: 'POST',
      headers: json,
      body: JSON.stringify({ email: EMAIL, code, account }),
    });
    const signup = (await verified.json()) as { api_key: string; account_id: string };
    apiKey = signup.api_key;
    accountId = signup.account_id;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function start(authorization: string = `Bearer ${apiKey}`) {
    return app.request('/v1/connect/meta/start', {
      method: 'POST',
      headers: authorization ? { Authorization: authorization } : {},
    });
  }

  async function startState(): Promise<string> {
    const response = await start();
    expect(response.status).toBe(200);
    const { url } = (await response.json()) as { url: string };
    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe(`https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`);
    expect(Object.fromEntries(parsed.searchParams.entries())).toMatchObject({
      client_id: APP_ID,
      redirect_uri: `${PUBLIC_URL}/v1/connect/meta/callback`,
      scope: META_OAUTH_SCOPES,
      response_type: 'code',
    });
    return parsed.searchParams.get('state')!;
  }

  function callback(state: string, query = '') {
    return app.request(
      `/v1/connect/meta/callback?code=auth-code&state=${encodeURIComponent(state)}${query}`,
    );
  }

  async function linkEvents() {
    return (await db.select().from(schema.outbox))
      .filter((row) => row.type === 'temari.connection.meta_page_linked.v1'
        && row.accountId === accountId);
  }

  it('starts OAuth with a signed state bound to the account and key', async () => {
    const state = await startState();

    const verified = verifyMetaOAuthState(state, SECRETS_KEY);
    const [row] = await db.select().from(schema.apiKeys);
    expect(verified).toMatchObject({ account_id: accountId, api_key_id: row?.id });
  });

  it('requires a bearer key with connections:write', async () => {
    expect((await start('')).status).toBe(401);
    expect((await start('Bearer nope')).status).toBe(401);

    const issued = await app.request('/v1/commands/apikey.issue', {
      method: 'POST',
      headers: { ...json, Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ name: 'readonly', scopes: ['leads:read'] }),
    });
    const { api_key } = (await issued.json()) as { api_key: string };
    const forbidden = await start(`Bearer ${api_key}`);

    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toEqual({ error: 'forbidden' });
  });

  it('links both pages with encrypted credentials and one event each, and upserts on re-run', async () => {
    const state = await startState();
    const first = await callback(state);

    const html = await first.text();
    expect(first.status).toBe(200);
    expect(html).toContain('Connected 2 pages. You can close this window.');
    expect(html).toContain('Se conectaron 2 páginas.');
    const connections = await db.select().from(schema.connections);
    expect(connections).toHaveLength(2);
    expect(connections.map((row) => row.externalRef).sort()).toEqual(['page-1', 'page-2']);
    for (const row of connections) {
      expect(decryptSecret(row.credentials!, SECRETS_KEY)).toBe(
        row.externalRef === 'page-1' ? PAGE_1.access_token : PAGE_2.access_token,
      );
      expect(row.credentials).not.toContain('page-token');
    }
    const events = await linkEvents();
    expect(events).toHaveLength(2);
    expect(events.every((row) => row.accountId === accountId)).toBe(true);
    for (const row of events) {
      expect(connectionMetaPageLinkedV1.data.parse(row.envelope.data).page_id)
        .toMatch(/^page-[12]$/);
    }

    const again = await callback(await startState());
    expect(again.status).toBe(200);
    expect(await db.select().from(schema.connections)).toHaveLength(2);
  });

  it('skips a page linked to another account and reports the number linked', async () => {
    await db.insert(schema.accounts).values({
      id: '018f0000-0000-7000-8000-00000000000b',
      name: 'Other broker', country: 'MX', timezone: 'America/Mexico_City',
    });
    await executeCommand(db, 'connection.link_meta_page', {
      page_id: PAGE_1.id,
      page_name: 'Other account page',
      credentials: encryptSecret('other-page-token', SECRETS_KEY),
    }, {
      accountId: '018f0000-0000-7000-8000-00000000000b',
      actor: { type: 'integration', id: 'meta_oauth' },
      correlationId: 'setup',
    });

    const response = await callback(await startState());

    expect(response.status).toBe(200);
    expect(await response.text()).toContain('Connected 1 pages.');
    expect(await db.select().from(schema.connections)).toHaveLength(2);
    expect(await linkEvents()).toHaveLength(1);
  });

  it('rejects tampered, expired and cancelled OAuth with a generic page', async () => {
    const state = await startState();
    const tampered = `${state.slice(0, -1)}${state.endsWith('A') ? 'B' : 'A'}`;
    const expired = createMetaOAuthState({
      accountId,
      apiKeyId: 'key-1',
      secretsKey: SECRETS_KEY,
      now: Date.now() - 11 * 60 * 1000,
    });
    const responses = [
      await callback(tampered),
      await callback(expired),
      await app.request('/v1/connect/meta/callback?error=access_denied&state=ignored'),
    ];

    for (const response of responses) {
      expect(response.status).toBe(400);
      expect(response.headers.get('content-type')).toContain('text/html');
      const body = await response.text();
      expect(body).toContain('We could not connect Meta.');
      expect(body).toContain('No pudimos conectar Meta.');
      expect(body).not.toContain('auth-code');
      expect(body).not.toContain(state);
      expect(body).not.toContain('access_denied');
    }
    expect(await db.select().from(schema.connections)).toEqual([]);
  });

  it('rejects a reused state without linking anything', async () => {
    const state = await startState();
    expect((await callback(state)).status).toBe(200);
    const graphCalls = fetchMock.mock.calls.length;

    const replay = await callback(state);

    expect(replay.status).toBe(400);
    expect(await replay.text()).toContain('We could not connect Meta.');
    expect(fetchMock.mock.calls).toHaveLength(graphCalls);
    expect(await db.select().from(schema.connections)).toHaveLength(2);
    expect(await linkEvents()).toHaveLength(2);
  });

  it('rejects a callback whose starting key was revoked', async () => {
    const state = await startState();
    const { api_key_id } = verifyMetaOAuthState(state, SECRETS_KEY)!;
    const revoked = await app.request('/v1/commands/apikey.revoke', {
      method: 'POST',
      headers: { ...json, Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ api_key_id }),
    });
    expect(revoked.status).toBe(200);

    const response = await callback(state);

    expect(response.status).toBe(400);
    expect(await response.text()).toContain('We could not connect Meta.');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await db.select().from(schema.connections)).toEqual([]);
  });

  it('rejects a callback whose starting key lacks connections:write', async () => {
    const issued = await app.request('/v1/commands/apikey.issue', {
      method: 'POST',
      headers: { ...json, Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ name: 'readonly', scopes: ['leads:read'] }),
    });
    expect(issued.status).toBe(200);
    const { api_key_id } = (await issued.json()) as { api_key_id: string };
    const state = createMetaOAuthState({
      accountId, apiKeyId: api_key_id, secretsKey: SECRETS_KEY,
    });

    const response = await callback(state);

    expect(response.status).toBe(400);
    expect(await response.text()).toContain('We could not connect Meta.');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await db.select().from(schema.connections)).toEqual([]);
  });

  it('rejects a callback whose state names another account', async () => {
    const [row] = await db.select().from(schema.apiKeys);
    const state = createMetaOAuthState({
      accountId: newId(),
      apiKeyId: row!.id,
      secretsKey: SECRETS_KEY,
    });

    const response = await callback(state);

    expect(response.status).toBe(400);
    expect(await response.text()).toContain('We could not connect Meta.');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await db.select().from(schema.connections)).toEqual([]);
  });

  it('never logs the code, state or page tokens', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const state = await startState();

    await callback(state);

    const logged = log.mock.calls.map((call) => call.map(String).join(' ')).join(' ');
    for (const secret of ['auth-code', state, PAGE_1.access_token, PAGE_2.access_token]) {
      expect(logged).not.toContain(secret);
    }
  });

  it('hides Graph errors from the browser and the logs', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    fetchMock.mockImplementation(async () => jsonResponse({
      error: {
        message: `bad token ${PAGE_1.access_token} for code auth-code`,
        code: 190,
        type: 'OAuthException',
      },
    }, 400));

    const response = await callback(await startState());

    expect(response.status).toBe(400);
    const body = await response.text();
    expect(body).toContain('We could not connect Meta.');
    for (const secret of ['auth-code', PAGE_1.access_token, PAGE_2.access_token]) {
      expect(body).not.toContain(secret);
    }
    const logged = [...log.mock.calls, ...errorLog.mock.calls]
      .map((call) => call.map(String).join(' ')).join(' ');
    for (const secret of ['auth-code', PAGE_1.access_token, PAGE_2.access_token]) {
      expect(logged).not.toContain(secret);
    }
  });

  it('answers 503 when Meta connect env is missing', async () => {
    const unconfigured = createApp({ db, meta: { appSecret: APP_SECRET } });

    const startResponse = await unconfigured.request('/v1/connect/meta/start', {
      method: 'POST', headers: { Authorization: `Bearer ${apiKey}` },
    });
    const callbackResponse = await unconfigured.request('/v1/connect/meta/callback?code=x&state=y');

    expect(startResponse.status).toBe(503);
    expect(await startResponse.json()).toEqual({ error: 'meta_not_configured' });
    expect(callbackResponse.status).toBe(503);
    expect(await callbackResponse.json()).toEqual({ error: 'meta_not_configured' });
  });
});
