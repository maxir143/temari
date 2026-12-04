import { describe, expect, it } from 'vitest';
import {
  createGmailOAuthState,
  GMAIL_OAUTH_SCOPES,
  GMAIL_OAUTH_TTL_MS,
  gmailOAuthUrl,
  verifyGmailOAuthState,
} from './oauth.ts';

const KEY = 'state-signing-key';

describe('Gmail OAuth state', () => {
  it('signs the account, key id, expiry and nonce in base64url', () => {
    const state = createGmailOAuthState({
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
      exp: 1_000_000 + GMAIL_OAUTH_TTL_MS,
      nonce: 'nonce-1',
    });
    expect(verifyGmailOAuthState(state, KEY, 1_000_001)).toMatchObject({
      account_id: 'account-1',
      api_key_id: 'key-1',
      nonce: 'nonce-1',
    });
  });

  it('rejects tampered, expired, malformed and wrongly signed state', () => {
    const state = createGmailOAuthState({
      accountId: 'account-1', apiKeyId: 'key-1', secretsKey: KEY, now: 1_000_000,
    });
    const [payload, signature] = state.split('.');
    const tampered = Buffer.from(JSON.stringify({
      account_id: 'other', api_key_id: 'key-1',
      exp: 1_000_000 + GMAIL_OAUTH_TTL_MS, nonce: 'nonce-1',
    })).toString('base64url');

    expect(verifyGmailOAuthState(`${tampered}.${signature}`, KEY, 1_000_001)).toBeNull();
    expect(verifyGmailOAuthState(state, KEY, 1_000_000 + GMAIL_OAUTH_TTL_MS)).toBeNull();
    expect(verifyGmailOAuthState(state, 'wrong-key', 1_000_001)).toBeNull();
    expect(verifyGmailOAuthState(state.replace('.', ''), KEY, 1_000_001)).toBeNull();
    expect(verifyGmailOAuthState(undefined, KEY, 1_000_001)).toBeNull();
  });

  it('builds the authorize URL with offline access, both scopes and consent', () => {
    const state = createGmailOAuthState({
      accountId: 'account-1', apiKeyId: 'key-1', secretsKey: KEY, now: 1_000_000,
    });
    const parsed = new URL(gmailOAuthUrl({
      clientId: 'client-id', redirectUri: 'http://localhost:3000/v1/connect/gmail/callback', state,
    }));

    expect(parsed.origin + parsed.pathname)
      .toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(parsed.searchParams.entries())).toEqual({
      client_id: 'client-id',
      redirect_uri: 'http://localhost:3000/v1/connect/gmail/callback',
      response_type: 'code',
      scope: GMAIL_OAUTH_SCOPES,
      access_type: 'offline',
      prompt: 'consent',
      state,
    });
    expect(GMAIL_OAUTH_SCOPES.split(' ')).toEqual([
      'https://www.googleapis.com/auth/gmail.readonly',
      'https://www.googleapis.com/auth/gmail.send',
    ]);
  });
});
