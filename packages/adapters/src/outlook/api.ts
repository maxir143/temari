import { z } from 'zod';

const TOKEN_URL = 'https://login.microsoftonline.com/common/oauth2/v2.0/token';
const GRAPH = 'https://graph.microsoft.com';
const DELTA_PATH = '/v1.0/me/mailFolders/inbox/messages/delta';
const SELECT = 'from,subject,body,internetMessageId,conversationId,receivedDateTime';
const PREFER = 'outlook.body-content-type="text"';
const TOKEN_SCOPE = 'offline_access Mail.Read Mail.Send User.Read';

export class OutlookRetryableError extends Error {
  /** True only for 429: other retries, including 503, may hide a message Graph accepted. */
  constructor(message = 'outlook retryable', readonly definiteNonAcceptance = false) {
    super(message);
    this.name = 'OutlookRetryableError';
  }
}

/** A revoked grant cannot be refreshed: disconnect and ask the broker to reconnect. */
export class OutlookInvalidGrantError extends Error {
  constructor() {
    super('outlook invalid_grant');
    this.name = 'OutlookInvalidGrantError';
  }
}

/** A 410 means the delta cursor expired; start a fresh sync from now. */
export class OutlookCursorExpiredError extends Error {
  constructor() {
    super('outlook cursor expired');
    this.name = 'OutlookCursorExpiredError';
  }
}

export class OutlookUnsafeLinkError extends Error {
  constructor() {
    super('outlook paging link rejected');
    this.name = 'OutlookUnsafeLinkError';
  }
}

export class OutlookStatusError extends Error {
  constructor(readonly status: number, readonly code?: string) {
    super(`outlook ${status}${code ? ` ${code}` : ''}`);
    this.name = 'OutlookStatusError';
  }
}

export type OutlookOAuthApp = {
  clientId: string;
  clientSecret: string;
  redirectUri?: string;
};

export type OutlookTokens = {
  access_token: string;
  refresh_token: string;
  expires_in: number;
};

export const outlookMessage = z.object({
  id: z.string().min(1),
  from: z.object({
    emailAddress: z.object({ address: z.string().optional() }).optional(),
  }).optional(),
  subject: z.string().optional(),
  body: z.object({ contentType: z.string().optional(), content: z.string().optional() }).optional(),
  internetMessageId: z.string().optional(),
  conversationId: z.string().optional(),
  receivedDateTime: z.string().optional(),
  '@removed': z.object({ reason: z.string().optional() }).optional(),
});
export type OutlookMessage = z.infer<typeof outlookMessage>;

const tokenResponse = z.object({
  access_token: z.string().min(1),
  // Microsoft rotates the refresh token: the new one must always be stored.
  refresh_token: z.string().min(1),
  expires_in: z.number().int().positive(),
});

const mailboxResponse = z.object({
  mail: z.string().min(1).nullish(),
  userPrincipalName: z.string().min(1).nullish(),
});

const deltaResponse = z.object({
  value: z.array(outlookMessage).default([]),
  '@odata.nextLink': z.string().optional(),
  '@odata.deltaLink': z.string().optional(),
});

/** Provider response text may echo a token or a code; errors keep only a status and code. */
function errorCode(body: unknown): string | undefined {
  if (!body || typeof body !== 'object') return undefined;
  const error = (body as { error?: unknown }).error;
  const code = typeof error === 'string'
    ? error
    : (error as { code?: unknown } | null)?.code ?? (body as { code?: unknown }).code;
  if (typeof code !== 'string' || !/^[A-Za-z0-9_.-]{1,40}$/.test(code)) return undefined;
  return code;
}

async function outlookFetch(url: string, init: RequestInit, fetchImpl: typeof fetch): Promise<Response> {
  try {
    return await fetchImpl(url, init);
  } catch {
    throw new OutlookRetryableError();
  }
}

async function outlookJson(response: Response): Promise<unknown> {
  if (response.status === 429 || response.status >= 500) {
    throw new OutlookRetryableError(
      `outlook status ${response.status}`, response.status === 429,
    );
  }
  if (!response.ok) {
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    const code = errorCode(body);
    if (code === 'invalid_grant') throw new OutlookInvalidGrantError();
    throw new OutlookStatusError(response.status, code);
  }
  let text: string;
  try {
    text = await response.text();
  } catch {
    // The body read can abort after the headers arrived: retryable, never a definite answer.
    throw new OutlookRetryableError('outlook response unreadable');
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function form(init: Record<string, string>): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(init).toString(),
  };
}

function bearer(token: string, prefer = false): RequestInit {
  return {
    headers: {
      Authorization: `Bearer ${token}`,
      ...(prefer ? { Prefer: PREFER } : {}),
    },
  };
}

/** Only Graph links may be followed; a provider-supplied host is untrusted input. */
function graphLink(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new OutlookUnsafeLinkError();
  }
  if (parsed.origin !== GRAPH) throw new OutlookUnsafeLinkError();
  return parsed.toString();
}

export async function exchangeOutlookCode(
  code: string,
  app: OutlookOAuthApp,
  fetchImpl: typeof fetch = fetch,
): Promise<OutlookTokens> {
  if (!app.redirectUri) throw new Error('outlook redirect uri is required');
  const response = await outlookFetch(TOKEN_URL, form({
    client_id: app.clientId,
    client_secret: app.clientSecret,
    code,
    redirect_uri: app.redirectUri,
    grant_type: 'authorization_code',
    scope: TOKEN_SCOPE,
  }), fetchImpl);
  const parsed = tokenResponse.safeParse(await outlookJson(response));
  if (!parsed.success) throw new Error('invalid outlook token response');
  return parsed.data;
}

export async function refreshOutlookToken(
  refreshToken: string,
  app: OutlookOAuthApp,
  fetchImpl: typeof fetch = fetch,
): Promise<OutlookTokens> {
  // Same 60s cap as the send: the refresh and the send together stay inside the message.retry gate.
  const response = await outlookFetch(TOKEN_URL, {
    ...form({
      client_id: app.clientId,
      client_secret: app.clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
      scope: TOKEN_SCOPE,
    }),
    signal: AbortSignal.timeout(60_000),
  }, fetchImpl);
  const parsed = tokenResponse.safeParse(await outlookJson(response));
  if (!parsed.success) throw new Error('invalid outlook token response');
  return parsed.data;
}

/** `mail` is the broker's address; `userPrincipalName` is the fallback. */
export async function fetchOutlookMailbox(
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const url = new URL(`${GRAPH}/v1.0/me`);
  url.searchParams.set('$select', 'mail,userPrincipalName');
  const response = await outlookFetch(url.toString(), bearer(accessToken), fetchImpl);
  const parsed = mailboxResponse.safeParse(await outlookJson(response));
  if (!parsed.success) throw new Error('invalid outlook profile response');
  const mailbox = parsed.data.mail ?? parsed.data.userPrincipalName;
  if (!mailbox) throw new Error('outlook profile has no mailbox address');
  return mailbox;
}

/**
 * A non-Graph cursor is the ISO connect time: the first delta sync filters by it.
 * Follow only Graph nextLinks; the final deltaLink becomes the next cursor.
 */
export async function fetchOutlookDelta(
  accessToken: string,
  cursor: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ messages: OutlookMessage[]; deltaLink: string }> {
  let url: string;
  if (cursor.startsWith(`${GRAPH}/`)) {
    url = graphLink(cursor);
  } else {
    const since = new Date(cursor);
    if (Number.isNaN(since.getTime())) throw new Error('invalid outlook cursor');
    const initial = new URL(`${GRAPH}${DELTA_PATH}`);
    initial.searchParams.set('$select', SELECT);
    initial.searchParams.set('$filter', `receivedDateTime ge ${since.toISOString()}`);
    url = initial.toString();
  }

  const messages: OutlookMessage[] = [];
  // shortcut: cap paging so a stuck provider cannot spin forever; raise when large inboxes need it
  for (let page = 0; page < 100; page += 1) {
    const response = await outlookFetch(url, bearer(accessToken, true), fetchImpl);
    if (response.status === 410) throw new OutlookCursorExpiredError();
    const parsed = deltaResponse.safeParse(await outlookJson(response));
    if (!parsed.success) throw new Error('invalid outlook delta response');

    for (const item of parsed.data.value) {
      if (!item['@removed']) messages.push(item);
    }
    const deltaLink = parsed.data['@odata.deltaLink'];
    const nextLink = parsed.data['@odata.nextLink'];
    if (deltaLink) return { messages, deltaLink: graphLink(deltaLink) };
    if (nextLink) {
      url = graphLink(nextLink);
      continue;
    }
    throw new Error('outlook delta response has no cursor');
  }
  throw new OutlookRetryableError('outlook delta paging did not finish');
}

/** Text is requested through Prefer; strip tags only if Graph answers with HTML anyway. */
export function decodeOutlookBody(message: OutlookMessage): string {
  const content = message.body?.content ?? '';
  if (message.body?.contentType !== 'html') return content;
  return content
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 202 answers have no provider id: the caller records `sent` without one. */
export async function sendOutlookMessage(
  input: { subject: string; body: string; to: string; replyToId?: string },
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const url = input.replyToId
    ? `${GRAPH}/v1.0/me/messages/${encodeURIComponent(input.replyToId)}/reply`
    : `${GRAPH}/v1.0/me/sendMail`;
  const payload = input.replyToId
    ? { comment: input.body }
    : {
      message: {
        subject: input.subject,
        body: { contentType: 'Text', content: input.body },
        toRecipients: [{ emailAddress: { address: input.to } }],
      },
      saveToSentItems: true,
    };
  const response = await outlookFetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    // A timeout may fire after Graph accepted the request: it surfaces as ambiguous, never definite.
    signal: AbortSignal.timeout(60_000),
  }, fetchImpl);
  // A 2xx status is Graph's acceptance and the body is empty: never let a body read make it ambiguous.
  if (response.ok) return;
  await outlookJson(response);
}
