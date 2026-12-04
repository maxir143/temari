import { describe, expect, it } from 'vitest';
import {
  createOutlookOAuthState,
  OUTLOOK_OAUTH_SCOPES,
  OUTLOOK_OAUTH_TTL_MS,
  outlookOAuthUrl,
  verifyOutlookOAuthState,
} from './oauth.ts';

const KEY = 'state-signing-key';

describe('Outlook OAuth state', () => {
  it('signs the account, key id, expiry and nonce in base64url', () => {
    const state = createOutlookOAuthState({
      accountId: 'account-1', apiKeyId: 'key-1', secretsKey: KEY,
      now: 1_000_000, nonce: 'nonce-1',
    });
    const [payload, signature] = state.split('.');

    expect(payload).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(signature).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.parse(Buffer.from(payload!, 'base64url').toString('utf8'))).toEqual({
      account_id: 'account-1', api_key_id: 'key-1',
      exp: 1_000_000 + OUTLOOK_OAUTH_TTL_MS, nonce: 'nonce-1',
    });
    expect(verifyOutlookOAuthState(state, KEY, 1_000_001)).toMatchObject({
      account_id: 'account-1', api_key_id: 'key-1', nonce: 'nonce-1',
    });
  });

  it('rejects tampered, expired, malformed and wrongly signed state', () => {
    const state = createOutlookOAuthState({
      accountId: 'account-1', apiKeyId: 'key-1', secretsKey: KEY, now: 1_000_000,
    });
    const [payload, signature] = state.split('.');
    const tamperedNonce = Buffer.from(JSON.stringify({
      account_id: 'account-1', api_key_id: 'key-1',
      exp: 1_000_000 + OUTLOOK_OAUTH_TTL_MS, nonce: 'nonce-2',
    })).toString('base64url');

    expect(verifyOutlookOAuthState(`${tamperedNonce}.${signature}`, KEY, 1_000_001)).toBeNull();
    expect(verifyOutlookOAuthState(state, KEY, 1_000_000 + OUTLOOK_OAUTH_TTL_MS)).toBeNull();
    expect(verifyOutlookOAuthState(state, 'wrong-key', 1_000_001)).toBeNull();
    expect(verifyOutlookOAuthState(state.replace('.', ''), KEY, 1_000_001)).toBeNull();
    expect(verifyOutlookOAuthState(null, KEY, 1_000_001)).toBeNull();
  });

  it('builds the Microsoft authorize URL with its response mode and scopes', () => {
    const state = createOutlookOAuthState({
      accountId: 'account-1', apiKeyId: 'key-1', secretsKey: KEY, now: 1_000_000,
    });
    const parsed = new URL(outlookOAuthUrl({
      clientId: 'client-id', redirectUri: 'http://localhost:3000/v1/connect/outlook/callback', state,
    }));

    expect(parsed.origin + parsed.pathname)
      .toBe('https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
    expect(Object.fromEntries(parsed.searchParams.entries())).toEqual({
      client_id: 'client-id',
      response_type: 'code',
      redirect_uri: 'http://localhost:3000/v1/connect/outlook/callback',
      response_mode: 'query',
      scope: OUTLOOK_OAUTH_SCOPES,
      state,
    });
    expect(OUTLOOK_OAUTH_SCOPES.split(' ')).toEqual([
      'offline_access', 'Mail.Read', 'Mail.Send', 'User.Read',
    ]);
  });
});
