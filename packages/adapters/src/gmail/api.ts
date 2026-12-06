import { z } from 'zod';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GMAIL_URL = 'https://gmail.googleapis.com/gmail/v1/users/me';

export const GMAIL_INBOX = 'INBOX';

export class GmailRetryableError extends Error {
  /** True only for 429: other retries, including 503, may hide a message Gmail accepted. */
  constructor(message = 'gmail retryable', readonly definiteNonAcceptance = false) {
    super(message);
    this.name = 'GmailRetryableError';
  }
}

/** A revoked grant cannot be refreshed: disconnect and ask the broker to reconnect. */
export class GmailInvalidGrantError extends Error {
  constructor() {
    super('gmail invalid_grant');
    this.name = 'GmailInvalidGrantError';
  }
}

/** The history cursor is older than Gmail keeps it (404). */
export class GmailHistoryExpiredError extends Error {
  constructor() {
    super('gmail history expired');
    this.name = 'GmailHistoryExpiredError';
  }
}

export class GmailStatusError extends Error {
  constructor(readonly status: number, readonly code?: string) {
    super(`gmail ${status}${code ? ` ${code}` : ''}`);
    this.name = 'GmailStatusError';
  }
}

export type GmailOAuthApp = {
  clientId: string;
  clientSecret: string;
  redirectUri?: string;
};

export type GmailTokens = {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
};

export type GmailProfile = { emailAddress: string; historyId: string };
export type GmailHistory = { messageIds: string[]; historyId: string };

export type GmailPart = {
  mimeType?: string;
  body?: { data?: string };
  parts?: GmailPart[];
};

const gmailPart: z.ZodType<GmailPart> = z.lazy(() => z.object({
  mimeType: z.string().optional(),
  body: z.object({ data: z.string().optional() }).optional(),
  parts: z.array(gmailPart).optional(),
}));

export const gmailMessage = z.object({
  id: z.string().min(1),
  threadId: z.string().optional(),
  internalDate: z.string().optional(),
  payload: z.object({
    mimeType: z.string().optional(),
    headers: z.array(z.object({ name: z.string(), value: z.string() })).default([]),
    parts: z.array(gmailPart).optional(),
    body: z.object({ mimeType: z.string().optional(), data: z.string().optional() }).optional(),
  }),
});

export type GmailMessage = z.infer<typeof gmailMessage>;

const tokenResponse = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().int().positive(),
});

const profileResponse = z.object({
  emailAddress: z.string().min(1),
  historyId: z.string().min(1),
});

const historyResponse = z.object({
  historyId: z.string().min(1),
  history: z.array(z.object({
    messagesAdded: z.array(z.object({
      message: z.object({ id: z.string().min(1) }),
    })).optional(),
  })).default([]),
  nextPageToken: z.string().optional(),
});

/** Provider response text may echo a token or code, so errors keep only a status and code. */
function errorCode(body: unknown): string | undefined {
  const error = (body as { error?: unknown; code?: unknown } | null)?.error;
  const code = typeof error === 'string'
    ? error
    : (body as { code?: unknown } | null)?.code;
  if (code !== 'invalid_grant' && (typeof code !== 'string' || !/^[A-Za-z0-9_.-]{1,40}$/.test(code))) {
    return undefined;
  }
  return code;
}

async function gmailFetch(url: string, init: RequestInit, fetchImpl: typeof fetch): Promise<Response> {
  try {
    return await fetchImpl(url, init);
  } catch {
    throw new GmailRetryableError();
  }
}

async function gmailJson(response: Response): Promise<unknown> {
  if (response.status === 429 || response.status >= 500) {
    throw new GmailRetryableError(`gmail status ${response.status}`, response.status === 429);
  }
  if (!response.ok) {
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    const code = errorCode(body);
    if (code === 'invalid_grant') throw new GmailInvalidGrantError();
    throw new GmailStatusError(response.status, code);
  }
  let text: string;
  try {
    text = await response.text();
  } catch {
    // The body read can abort after Gmail accepted a send: ambiguous, never a definite failure.
    throw new GmailRetryableError('gmail response unreadable');
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('invalid gmail response');
  }
}

function form(init: Record<string, string>): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(init).toString(),
  };
}

function bearer(token: string): RequestInit {
  return { headers: { Authorization: `Bearer ${token}` } };
}

export async function exchangeGmailCode(
  code: string,
  app: GmailOAuthApp,
  fetchImpl: typeof fetch = fetch,
): Promise<GmailTokens> {
  if (!app.redirectUri) throw new Error('gmail redirect uri is required');
  const response = await gmailFetch(TOKEN_URL, form({
    code,
    client_id: app.clientId,
    client_secret: app.clientSecret,
    redirect_uri: app.redirectUri,
    grant_type: 'authorization_code',
  }), fetchImpl);
  const parsed = tokenResponse.safeParse(await gmailJson(response));
  if (!parsed.success) throw new Error('invalid gmail token response');
  return parsed.data;
}

/** Gmail does not send a new refresh token on every refresh; keep the old one. */
export async function refreshGmailToken(
  refreshToken: string,
  app: GmailOAuthApp,
  fetchImpl: typeof fetch = fetch,
): Promise<GmailTokens> {
  // Same 60s cap as the send: the refresh and the send together stay inside the message.retry gate.
  const response = await gmailFetch(TOKEN_URL, {
    ...form({
      refresh_token: refreshToken,
      client_id: app.clientId,
      client_secret: app.clientSecret,
      grant_type: 'refresh_token',
    }),
    signal: AbortSignal.timeout(60_000),
  }, fetchImpl);
  const parsed = tokenResponse.safeParse(await gmailJson(response));
  if (!parsed.success) throw new Error('invalid gmail token response');
  return parsed.data;
}

/** Profile also gives the cursor for a freshly connected mailbox. */
export async function fetchGmailProfile(
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GmailProfile> {
  const response = await gmailFetch(`${GMAIL_URL}/profile`, bearer(accessToken), fetchImpl);
  const parsed = profileResponse.safeParse(await gmailJson(response));
  if (!parsed.success) throw new Error('invalid gmail profile response');
  return parsed.data;
}

/** Follow nextPageToken; the last response's historyId is the next cursor. */
export async function fetchGmailHistory(
  accessToken: string,
  startHistoryId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GmailHistory> {
  const messageIds: string[] = [];
  let pageToken: string | undefined;
  let historyId: string | undefined;
  // shortcut: cap paging so a stuck provider cannot spin forever; raise when large inboxes need it
  for (let page = 0; page < 100; page += 1) {
    const url = new URL(`${GMAIL_URL}/history`);
    url.searchParams.set('startHistoryId', startHistoryId);
    url.searchParams.set('historyTypes', 'messageAdded');
    url.searchParams.set('labelId', GMAIL_INBOX);
    if (pageToken) url.searchParams.set('pageToken', pageToken);

    const response = await gmailFetch(url.toString(), bearer(accessToken), fetchImpl);
    if (response.status === 404) throw new GmailHistoryExpiredError();
    const parsed = historyResponse.safeParse(await gmailJson(response));
    if (!parsed.success) throw new Error('invalid gmail history response');

    for (const record of parsed.data.history) {
      for (const added of record.messagesAdded ?? []) messageIds.push(added.message.id);
    }
    historyId = parsed.data.historyId;
    pageToken = parsed.data.nextPageToken;
    if (!pageToken) return { messageIds: [...new Set(messageIds)], historyId: historyId! };
  }
  throw new GmailRetryableError('gmail history paging did not finish');
}

export async function fetchGmailMessage(
  messageId: string,
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GmailMessage> {
  // Message ids come from Gmail history, but encode anyway: they are external input.
  const url = `${GMAIL_URL}/messages/${encodeURIComponent(messageId)}?format=full`;
  const response = await gmailFetch(url, bearer(accessToken), fetchImpl);
  const parsed = gmailMessage.safeParse(await gmailJson(response));
  if (!parsed.success) throw new Error('invalid gmail message response');
  return parsed.data;
}

export async function sendGmailMessage(
  input: { raw: string; threadId?: string },
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ id: string }> {
  const response = await gmailFetch(`${GMAIL_URL}/messages/send`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
    // A timeout may fire after Gmail accepted the request: it surfaces as ambiguous, never definite.
    signal: AbortSignal.timeout(60_000),
  }, fetchImpl);
  const body = await gmailJson(response);
  const parsed = z.object({ id: z.string().min(1) }).safeParse(body);
  if (!parsed.success) throw new Error('invalid gmail send response');
  return parsed.data;
}
