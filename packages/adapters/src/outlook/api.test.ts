import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  decodeOutlookBody,
  exchangeOutlookCode,
  fetchOutlookDelta,
  fetchOutlookMailbox,
  OutlookCursorExpiredError,
  OutlookInvalidGrantError,
  OutlookRetryableError,
  OutlookStatusError,
  OutlookUnsafeLinkError,
  refreshOutlookToken,
  sendOutlookMessage,
} from './api.ts';

const APP = {
  clientId: 'client-id',
  clientSecret: 'client-secret',
  redirectUri: 'http://localhost:3000/v1/connect/outlook/callback',
};
const TOKEN = 'access-token-secret';
const DELTA_LINK = 'https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=next-page';

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status, headers: { 'content-type': 'application/json' },
  });
}

/** Headers arrive, then the body stream aborts (the 60s timeout firing mid-read). */
function brokenBody(status = 200): Response {
  return new Response(new ReadableStream({ pull: (c) => c.error(new Error('aborted')) }), { status });
}

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
}

describe('Outlook Graph API', () => {
  it('exchanges a code and always stores the rotated refresh token', async () => {
    const mock = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) => response({
      access_token: 'new-token', refresh_token: 'new-refresh', expires_in: 3600,
    }));
    const fetchImpl = mock as unknown as typeof fetch;

    expect(await exchangeOutlookCode('auth-code', APP, fetchImpl)).toEqual({
      access_token: 'new-token', refresh_token: 'new-refresh', expires_in: 3600,
    });
    expect(await refreshOutlookToken('old-refresh', APP, fetchImpl)).toEqual({
      access_token: 'new-token', refresh_token: 'new-refresh', expires_in: 3600,
    });

    const [codeForm, refreshForm] = mock.mock.calls.map((call) => String(call[1]?.body));
    expect(Object.fromEntries(new URLSearchParams(codeForm))).toEqual({
      client_id: APP.clientId, client_secret: APP.clientSecret, code: 'auth-code',
      redirect_uri: APP.redirectUri, grant_type: 'authorization_code',
      scope: 'offline_access Mail.Read Mail.Send User.Read',
    });
    expect(Object.fromEntries(new URLSearchParams(refreshForm!))).toEqual({
      client_id: APP.clientId, client_secret: APP.clientSecret,
      refresh_token: 'old-refresh', grant_type: 'refresh_token',
      scope: 'offline_access Mail.Read Mail.Send User.Read',
    });
  });

  it('reads mail, falls back to the principal name and rejects an empty profile', async () => {
    const profileFetch = vi.fn(async () => response(fixture('profile.json'))) as unknown as typeof fetch;
    expect(await fetchOutlookMailbox(TOKEN, profileFetch)).toBe('Vern_Ebert31@yahoo.com');
    const url = new URL(String(vi.mocked(profileFetch).mock.calls[0]![0]));
    expect(url.searchParams.get('$select')).toBe('mail,userPrincipalName');

    const mailOnly = vi.fn(async () => response({ mail: 'broker@example.com' })) as unknown as typeof fetch;
    expect(await fetchOutlookMailbox(TOKEN, mailOnly)).toBe('broker@example.com');

    const upnOnly = vi.fn(async () => response({
      userPrincipalName: 'fallback@temari.onmicrosoft.com',
    })) as unknown as typeof fetch;
    expect(await fetchOutlookMailbox(TOKEN, upnOnly)).toBe('fallback@temari.onmicrosoft.com');

    const neither = vi.fn(async () => response({
      mail: null, userPrincipalName: null,
    })) as unknown as typeof fetch;
    await expect(fetchOutlookMailbox(TOKEN, neither))
      .rejects.toThrow('outlook profile has no mailbox address');
  });

  it('filters the first sync by connect time, follows nextLink and stores the deltaLink', async () => {
    const mock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('skiptoken=page2')) return response(fixture('delta-final.json'));
      return response(fixture('delta-first.json'));
    });
    const fetchImpl = mock as unknown as typeof fetch;

    const result = await fetchOutlookDelta(
      TOKEN, '2026-12-03T00:00:00.000Z', fetchImpl,
    );

    expect(result.deltaLink).toBe(DELTA_LINK);
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0]).toMatchObject({
      id: 'AAMkAGV4YW1wbGUtbWVzc2FnZS0x',
      internetMessageId: '<alexander-1@hotmail.com>',
      conversationId: 'conversation-1',
    });
    expect(decodeOutlookBody(result.messages[0]!)).toBe('Hola, ¿qué tal?');

    const first = new URL(String(mock.mock.calls[0]![0]));
    expect(first.origin + first.pathname).toBe(
      'https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta',
    );
    expect(first.searchParams.get('$select')).toBe(
      'from,subject,body,internetMessageId,conversationId,receivedDateTime',
    );
    expect(first.searchParams.get('$filter')).toBe('receivedDateTime ge 2026-12-03T00:00:00.000Z');
    expect(mock.mock.calls[0]![1]?.headers).toMatchObject({
      Prefer: 'outlook.body-content-type="text"',
    });
  });

  it('reuses a deltaLink cursor, skips removed items and rejects a foreign paging link', async () => {
    const fetchImpl = vi.fn(async () => response(fixture('delta-final.json'))) as unknown as typeof fetch;
    expect(await fetchOutlookDelta(TOKEN, DELTA_LINK, fetchImpl)).toMatchObject({
      messages: [], deltaLink: DELTA_LINK,
    });
    expect(String(vi.mocked(fetchImpl).mock.calls[0]![0])).toBe(DELTA_LINK);

    const foreign = vi.fn(async () => response({
      value: [], '@odata.nextLink': 'https://evil.example.com/steal-token',
    })) as unknown as typeof fetch;
    await expect(fetchOutlookDelta(TOKEN, DELTA_LINK, foreign))
      .rejects.toBeInstanceOf(OutlookUnsafeLinkError);
    expect(foreign).toHaveBeenCalledTimes(1);
  });

  it('rejects a foreign, spoofed or non-HTTPS deltaLink loaded from the DB cursor', async () => {
    const cursors = [
      'https://evil.example.com/v1.0/me/messages/delta?$deltatoken=x',
      'https://graph.microsoft.com.evil.example.com/v1.0/me/messages/delta?$deltatoken=x',
      'https://graph.microsoft.com@evil.example.com/v1.0/me/messages/delta?$deltatoken=x',
      'http://graph.microsoft.com/v1.0/me/messages/delta?$deltatoken=x',
      'https://graph.microsoft.com:8443/v1.0/me/messages/delta?$deltatoken=x',
    ];
    for (const cursor of cursors) {
      const fetchImpl = vi.fn(async () => response(fixture('delta-final.json'))) as unknown as typeof fetch;
      await expect(fetchOutlookDelta(TOKEN, cursor, fetchImpl)).rejects.toThrow();
      expect(fetchImpl, cursor).not.toHaveBeenCalled();
    }
  });

  it('recognises an expired cursor, revoked grant, retryables and sanitised 4xx', async () => {
    const expired = (async () => new Response('', { status: 410 })) as unknown as typeof fetch;
    await expect(fetchOutlookDelta(TOKEN, DELTA_LINK, expired))
      .rejects.toBeInstanceOf(OutlookCursorExpiredError);

    const revoked = (async () => response({
      error: { code: 'invalid_grant', message: TOKEN },
    }, 400)) as unknown as typeof fetch;
    await expect(refreshOutlookToken('refresh', APP, revoked))
      .rejects.toBeInstanceOf(OutlookInvalidGrantError);

    for (const [fetchImpl, definite] of [
      [async () => response({}, 429), true],
      [async () => response({}, 503), false],
      [async () => response({}, 500), false],
      [async () => { throw new Error(`socket broke for ${TOKEN}`); }, false],
    ] as const) {
      const error = await fetchOutlookMailbox(TOKEN, fetchImpl as unknown as typeof fetch)
        .catch((cause: unknown) => cause);
      expect(error).toBeInstanceOf(OutlookRetryableError);
      expect((error as OutlookRetryableError).definiteNonAcceptance).toBe(definite);
    }

    const bad = (async () => response({
      error: { code: 'invalid_request', message: TOKEN },
    }, 400)) as unknown as typeof fetch;
    const error = await fetchOutlookMailbox(TOKEN, bad).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(OutlookStatusError);
    expect((error as Error).message).toBe('outlook 400 invalid_request');
    expect((error as Error).message).not.toContain(TOKEN);
  });

  it('sends a new thread through sendMail and replies through /reply with no provider id', async () => {
    const mock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response('', { status: 202 }));
    const fetchImpl = mock as unknown as typeof fetch;
    const input = {
      subject: 'Re: Casa en Polanco', body: 'Hola, ¿qué tal?', to: 'ana@example.com',
    };

    await expect(sendOutlookMessage(input, TOKEN, fetchImpl)).resolves.toBeUndefined();
    const [newUrl, newInit] = mock.mock.calls[0]!;
    expect(String(newUrl)).toBe('https://graph.microsoft.com/v1.0/me/sendMail');
    expect(JSON.parse(String(newInit?.body))).toEqual({
      message: {
        subject: input.subject,
        body: { contentType: 'Text', content: input.body },
        toRecipients: [{ emailAddress: { address: input.to } }],
      },
      saveToSentItems: true,
    });

    await sendOutlookMessage({ ...input, replyToId: 'graph-message-1' }, TOKEN, fetchImpl);
    const [replyUrl, replyInit] = mock.mock.calls[1]!;
    expect(String(replyUrl)).toBe(
      'https://graph.microsoft.com/v1.0/me/messages/graph-message-1/reply',
    );
    expect(JSON.parse(String(replyInit?.body))).toEqual({ comment: input.body });
  });

  it('treats a body-read failure on a send as ambiguous and keeps an empty 2xx body a success', async () => {
    const input = { subject: 'Hola', body: 'Hola', to: 'lead@example.com' };
    const stalled = (async () => brokenBody(202)) as unknown as typeof fetch;
    const error = await sendOutlookMessage(input, TOKEN, stalled).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(OutlookRetryableError);
    expect((error as OutlookRetryableError).definiteNonAcceptance).toBe(false);

    const empty = (async () => new Response(null, { status: 202 })) as unknown as typeof fetch;
    await expect(sendOutlookMessage(input, TOKEN, empty)).resolves.toBeUndefined();
  });

  it('bounds the token refresh with a timeout signal', async () => {
    const mock = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) => response({
      access_token: 't', refresh_token: 'r', expires_in: 3600,
    }));
    await refreshOutlookToken('refresh', APP, mock as unknown as typeof fetch);
    expect(mock.mock.calls[0]![1]?.signal).toBeInstanceOf(AbortSignal);
  });
});
