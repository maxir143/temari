import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  exchangeGmailCode,
  fetchGmailHistory,
  fetchGmailMessage,
  fetchGmailProfile,
  GmailHistoryExpiredError,
  GmailInvalidGrantError,
  GmailRetryableError,
  GmailStatusError,
  refreshGmailToken,
  sendGmailMessage,
} from './api.ts';

const APP = {
  clientId: 'client-id',
  clientSecret: 'client-secret',
  redirectUri: 'http://localhost:3000/v1/connect/gmail/callback',
};
const SECRET = 'access-token-secret';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** Headers arrive, then the body stream aborts (the 60s timeout firing mid-read). */
function brokenBody(status = 200): Response {
  return new Response(new ReadableStream({ pull: (c) => c.error(new Error('aborted')) }), { status });
}

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
}

describe('Gmail API', () => {
  it('exchanges the code with the exact redirect uri and refreshes with the grant', async () => {
    const mock = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) => json({
      access_token: 'new-token', refresh_token: 'new-refresh', expires_in: 3600,
    }));
    const fetchImpl = mock as unknown as typeof fetch;

    expect(await exchangeGmailCode('auth-code', APP, fetchImpl)).toEqual({
      access_token: 'new-token', refresh_token: 'new-refresh', expires_in: 3600,
    });
    expect(await refreshGmailToken('old-refresh', APP, fetchImpl)).toEqual({
      access_token: 'new-token', refresh_token: 'new-refresh', expires_in: 3600,
    });

    const [codeForm, refreshForm] = mock.mock.calls.map((call) => String(call[1]?.body));
    expect(Object.fromEntries(new URLSearchParams(codeForm))).toEqual({
      code: 'auth-code',
      client_id: APP.clientId,
      client_secret: APP.clientSecret,
      redirect_uri: APP.redirectUri,
      grant_type: 'authorization_code',
    });
    expect(Object.fromEntries(new URLSearchParams(refreshForm!))).toEqual({
      refresh_token: 'old-refresh',
      client_id: APP.clientId,
      client_secret: APP.clientSecret,
      grant_type: 'refresh_token',
    });
  });

  it('reads the profile and follows history paging to the next cursor', async () => {
    const mock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/profile')) return json({ emailAddress: 'broker@example.com', historyId: 'h1' });
      if (url.includes('pageToken=next')) {
        return json({ historyId: 'h3', history: [{ messagesAdded: [{ message: { id: 'm2' } }] }] });
      }
      return json({
        historyId: 'h2',
        history: [{ messagesAdded: [{ message: { id: 'm1' } }, { message: { id: 'm2' } }] }],
        nextPageToken: 'next',
      });
    });
    const fetchImpl = mock as unknown as typeof fetch;

    expect(await fetchGmailProfile(SECRET, fetchImpl)).toEqual({
      emailAddress: 'broker@example.com', historyId: 'h1',
    });
    expect(await fetchGmailHistory(SECRET, 'h1', fetchImpl)).toEqual({
      messageIds: ['m1', 'm2'], historyId: 'h3',
    });
    const url = new URL(String(mock.mock.calls[1]![0]));
    expect(url.searchParams.get('startHistoryId')).toBe('h1');
    expect(url.searchParams.get('historyTypes')).toBe('messageAdded');
    expect(url.searchParams.get('labelId')).toBe('INBOX');
  });

  it('recognises an expired cursor, invalid grant, retryables and sanitised 4xx', async () => {
    const expired = (async () => new Response('', { status: 404 })) as unknown as typeof fetch;
    await expect(fetchGmailHistory(SECRET, 'old', expired))
      .rejects.toBeInstanceOf(GmailHistoryExpiredError);

    const revoked = (async () => json({ error: 'invalid_grant', error_description: SECRET }, 400)) as unknown as typeof fetch;
    await expect(refreshGmailToken('refresh', APP, revoked))
      .rejects.toBeInstanceOf(GmailInvalidGrantError);

    for (const [fetchImpl, definite] of [
      [async () => json({}, 500), false],
      [async () => json({}, 503), false],
      [async () => json({}, 429), true],
      [async () => { throw new Error(`socket broke for ${SECRET}`); }, false],
    ] as const) {
      const error = await fetchGmailProfile(SECRET, fetchImpl as unknown as typeof fetch)
        .catch((cause: unknown) => cause);
      expect(error).toBeInstanceOf(GmailRetryableError);
      expect((error as GmailRetryableError).definiteNonAcceptance).toBe(definite);
    }

    const bad = (async () => json({ error: 'invalid_request', error_description: SECRET }, 400)) as unknown as typeof fetch;
    const error = await fetchGmailProfile(SECRET, bad).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(GmailStatusError);
    expect((error as Error).message).toBe('gmail 400 invalid_request');
    expect((error as Error).message).not.toContain(SECRET);
  });

  it('gets a full message and sends a base64url raw message with its thread', async () => {
    const mock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith('?format=full')) return json(fixture('message-plain.json'));
      return json({ id: 'sent-1' });
    });
    const fetchImpl = mock as unknown as typeof fetch;

    expect((await fetchGmailMessage('gmail-message-1', SECRET, fetchImpl)).id)
      .toBe('gmail-message-1');
    expect(await sendGmailMessage({ raw: 'cmF3', threadId: 'gmail-thread-1' }, SECRET, fetchImpl))
      .toEqual({ id: 'sent-1' });

    const [getUrl, sendUrl] = mock.mock.calls.map((call) => String(call[0]));
    expect(getUrl).toContain('/messages/gmail-message-1?format=full');
    expect(sendUrl).toContain('/messages/send');
    expect(JSON.parse(String(mock.mock.calls[1]![1]?.body))).toEqual({
      raw: 'cmF3', threadId: 'gmail-thread-1',
    });
  });

  it('treats a body-read failure on a send as ambiguous, a malformed 2xx body as invalid', async () => {
    const stalled = (async () => brokenBody()) as unknown as typeof fetch;
    const error = await sendGmailMessage({ raw: 'cmF3' }, SECRET, stalled).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(GmailRetryableError);
    expect((error as GmailRetryableError).definiteNonAcceptance).toBe(false);

    const malformed = (async () => new Response('not json', { status: 200 })) as unknown as typeof fetch;
    const invalid = await sendGmailMessage({ raw: 'cmF3' }, SECRET, malformed).catch((cause: unknown) => cause);
    expect(invalid).not.toBeInstanceOf(GmailRetryableError);
    expect((invalid as Error).message).toBe('invalid gmail response');
  });

  it('bounds the token refresh with a timeout signal', async () => {
    const mock = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) => json({
      access_token: 't', expires_in: 3600,
    }));
    await refreshGmailToken('refresh', APP, mock as unknown as typeof fetch);
    expect(mock.mock.calls[0]![1]?.signal).toBeInstanceOf(AbortSignal);
  });
});
