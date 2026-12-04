import { describe, expect, it, vi } from 'vitest';
import {
  exchangeMetaCode,
  exchangeMetaLongLivedToken,
  fetchMetaPages,
  GRAPH_VERSION,
  RetryableError,
  subscribeMetaPage,
} from './graph.ts';
import {
  createMetaOAuthState,
  META_OAUTH_SCOPES,
  META_OAUTH_TTL_MS,
  metaOAuthUrl,
  verifyMetaOAuthState,
} from './oauth.ts';

const KEY = 'state-signing-key';
const APP = {
  appId: 'app-id',
  appSecret: 'app-secret',
  redirectUri: 'http://localhost:3000/v1/connect/meta/callback',
};
const USER_TOKEN = 'short-lived-secret';
const PAGE_TOKEN = 'page-token-secret';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('Meta OAuth state', () => {
  it('signs the account, key id, expiry and nonce in base64url', () => {
    const state = createMetaOAuthState({
      accountId: 'account-1',
      apiKeyId: 'key-1',
      secretsKey: KEY,
      now: 1_000_000,
      nonce: 'nonce-1',
    });
    const [payload, signature] = state.split('.');

    expect(payload).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(signature).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.parse(Buffer.from(payload!, 'base64url').toString('utf8'))).toEqual({
      account_id: 'account-1',
      api_key_id: 'key-1',
      exp: 1_000_000 + META_OAUTH_TTL_MS,
      nonce: 'nonce-1',
    });
    expect(verifyMetaOAuthState(state, KEY, 1_000_001)).toMatchObject({
      account_id: 'account-1',
      api_key_id: 'key-1',
    });
  });

  it('rejects tampered, expired, malformed and wrongly signed state', () => {
    const state = createMetaOAuthState({
      accountId: 'account-1', apiKeyId: 'key-1', secretsKey: KEY, now: 1_000_000,
    });
    const [payload, signature] = state.split('.');
    const tamperedPayload = Buffer.from(JSON.stringify({
      account_id: 'other-account', api_key_id: 'key-1',
      exp: 1_000_000 + META_OAUTH_TTL_MS, nonce: 'nonce-1',
    })).toString('base64url');

    expect(verifyMetaOAuthState(`${tamperedPayload}.${signature}`, KEY, 1_000_001)).toBeNull();
    expect(verifyMetaOAuthState(state, KEY, 1_000_000 + META_OAUTH_TTL_MS)).toBeNull();
    expect(verifyMetaOAuthState(state, 'wrong-key', 1_000_001)).toBeNull();
    expect(verifyMetaOAuthState(state.replace('.', ''), KEY, 1_000_001)).toBeNull();
    expect(verifyMetaOAuthState(undefined, KEY, 1_000_001)).toBeNull();
  });

  it('builds the authorize URL with every scope and the redirect URI', () => {
    const state = createMetaOAuthState({
      accountId: 'account-1', apiKeyId: 'key-1', secretsKey: KEY, now: 1_000_000,
    });
    const url = metaOAuthUrl({ appId: APP.appId, redirectUri: APP.redirectUri, state });
    const parsed = new URL(url);

    expect(parsed.origin + parsed.pathname).toBe(`https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`);
    expect(Object.fromEntries(parsed.searchParams.entries())).toEqual({
      client_id: APP.appId,
      redirect_uri: APP.redirectUri,
      state,
      scope: META_OAUTH_SCOPES,
      response_type: 'code',
    });
    expect(META_OAUTH_SCOPES.split(',')).toEqual([
      'pages_show_list', 'pages_read_engagement', 'pages_manage_metadata',
      'leads_retrieval', 'business_management',
    ]);
  });
});

describe('Meta OAuth Graph calls', () => {
  it('exchanges both tokens with the exact redirect URI', async () => {
    const mock = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) =>
      jsonResponse({ access_token: USER_TOKEN }));
    const fetchImpl = mock as unknown as typeof fetch;

    expect(await exchangeMetaCode('auth-code', APP, fetchImpl)).toBe(USER_TOKEN);
    expect(await exchangeMetaLongLivedToken(USER_TOKEN, APP, fetchImpl)).toBe(USER_TOKEN);

    const [shortUrl, longUrl] = mock.mock.calls.map((call) => String(call[0]));
    expect(shortUrl).toContain(`client_id=${APP.appId}`);
    expect(shortUrl).toContain(`redirect_uri=${encodeURIComponent(APP.redirectUri)}`);
    expect(shortUrl).toContain('code=auth-code');
    expect(longUrl).toContain('grant_type=fb_exchange_token');
    expect(longUrl).toContain(`fb_exchange_token=${encodeURIComponent(USER_TOKEN)}`);
  });

  it('follows paging.next and returns every page token', async () => {
    const next = `https://graph.facebook.com/${GRAPH_VERSION}/me/accounts?after=next`;
    const mock = vi.fn(async (input: string | URL | Request) => {
      if (String(input).includes('after=next')) {
        return jsonResponse({ data: [{ id: 'page-2', name: 'Second', access_token: 'token-2' }] });
      }
      return jsonResponse({
        data: [{ id: 'page-1', name: 'First', access_token: 'token-1' }],
        paging: { next },
      });
    });
    const fetchImpl = mock as unknown as typeof fetch;

    expect(await fetchMetaPages(USER_TOKEN, fetchImpl)).toEqual([
      { id: 'page-1', name: 'First', accessToken: 'token-1' },
      { id: 'page-2', name: 'Second', accessToken: 'token-2' },
    ]);
    expect(mock.mock.calls.some((call) => String(call[0]) === next)).toBe(true);
  });

  it('does not follow a paging link outside Graph', async () => {
    for (const next of [
      'https://evil.example/accounts',
      'http://graph.facebook.com/accounts',
      'https://graph.facebook.com.evil.example/accounts',
      'https://graph.facebook.com./accounts',
      'javascript:alert(1)',
    ]) {
      const fetchImpl = (async () => jsonResponse({
        data: [], paging: { next },
      })) as unknown as typeof fetch;

      await expect(fetchMetaPages(USER_TOKEN, fetchImpl))
        .rejects.toThrow('invalid meta graph paging');
    }
  });

  it('retries 5xx, 429 and network failures but not a Graph 4xx', async () => {
    for (const fetchImpl of [
      async () => jsonResponse({}, 500),
      async () => jsonResponse({}, 429),
      async () => { throw new Error(`socket broke for ${USER_TOKEN}`); },
    ] as unknown as typeof fetch[]) {
      await expect(exchangeMetaCode('auth-code', APP, fetchImpl))
        .rejects.toBeInstanceOf(RetryableError);
      await expect(subscribeMetaPage('page-1', PAGE_TOKEN, fetchImpl))
        .rejects.toBeInstanceOf(RetryableError);
    }

    const bad = (async () => jsonResponse({
      error: { message: `bad token ${USER_TOKEN} ${PAGE_TOKEN}`, code: 190, type: 'OAuthException' },
    }, 400)) as unknown as typeof fetch;
    const error = await exchangeMetaCode('auth-code', APP, bad).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(RetryableError);
    const message = error instanceof Error ? error.message : String(error);
    expect(message).toBe('graph error 400 190/OAuthException');
    expect(message).not.toContain(USER_TOKEN);
    expect(message).not.toContain(PAGE_TOKEN);
  });

  it('subscribes the page with its decrypted token', async () => {
    const mock = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) =>
      jsonResponse({ success: true }));
    const fetchImpl = mock as unknown as typeof fetch;

    await subscribeMetaPage('page-1', PAGE_TOKEN, fetchImpl);

    const [url, init] = mock.mock.calls[0]!;
    expect(String(url)).toContain(`/${GRAPH_VERSION}/page-1/subscribed_apps`);
    expect(String(url)).toContain('subscribed_fields=leadgen');
    expect(String(url)).toContain(`access_token=${encodeURIComponent(PAGE_TOKEN)}`);
    expect(init).toMatchObject({ method: 'POST' });
  });
});
