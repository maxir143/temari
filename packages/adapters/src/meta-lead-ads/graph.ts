import { z } from 'zod';

// shortcut: bump GRAPH_VERSION when Meta deprecates it (~2 years per version)
export const GRAPH_VERSION = 'v24.0';

const GRAPH_ORIGIN = 'https://graph.facebook.com';

export class RetryableError extends Error {
  constructor(message: string = 'retryable') {
    super(message);
    this.name = 'RetryableError';
  }
}

export const metaGraphLead = z.object({
  id: z.string().min(1),
  created_time: z.string().optional(),
  field_data: z.array(z.object({
    name: z.string(),
    values: z.array(z.union([z.string(), z.number(), z.boolean()])),
  }).passthrough()),
  form_id: z.string().optional(),
  ad_id: z.string().optional(),
  campaign_id: z.string().optional(),
  is_organic: z.boolean().optional(),
}).passthrough();

export type MetaGraphLead = z.infer<typeof metaGraphLead>;

/** Graph's `message` may echo a token or a code, so never include it in our error. */
function graphErrorDetail(body: unknown): string {
  const error = (body as { error?: { code?: unknown; type?: unknown } } | null)?.error;
  const code = typeof error?.code === 'number' ? String(error.code) : '-';
  const type = typeof error?.type === 'string' && /^[A-Za-z0-9_.-]+$/.test(error.type)
    ? error.type
    : '-';
  return `${code}/${type}`;
}

async function graphFailure(response: Response): Promise<void> {
  if (response.status === 429 || response.status >= 500) {
    throw new RetryableError(`meta graph status ${response.status}`);
  }
  if (response.ok) return;

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error(`graph error ${response.status} -/-`);
  }
  throw new Error(`graph error ${response.status} ${graphErrorDetail(body)}`);
}

async function graphJson(response: Response): Promise<unknown> {
  await graphFailure(response);
  try {
    return await response.json();
  } catch {
    throw new Error('invalid meta graph response');
  }
}

async function graphFetch(
  url: string,
  fetchImpl: typeof fetch,
  init?: RequestInit,
): Promise<Response> {
  try {
    return init === undefined ? await fetchImpl(url) : await fetchImpl(url, init);
  } catch {
    throw new RetryableError('meta graph unavailable');
  }
}

/** Fetch a lead with the page token. Never put the token in an error message. */
export async function fetchMetaLead(
  leadgenId: string,
  pageToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<MetaGraphLead> {
  const url = `${GRAPH_ORIGIN}/${GRAPH_VERSION}/${encodeURIComponent(leadgenId)}`
    + `?access_token=${encodeURIComponent(pageToken)}`
    + '&fields=id,created_time,field_data,form_id,ad_id,campaign_id,is_organic';

  const response = await graphFetch(url, fetchImpl);
  const body = await graphJson(response);
  const lead = metaGraphLead.safeParse(body);
  if (!lead.success) throw new Error('invalid meta graph lead');
  return lead.data;
}

export type MetaOAuthApp = {
  appId: string;
  appSecret: string;
  redirectUri: string;
};

export type MetaPage = {
  id: string;
  name: string;
  accessToken: string;
};

const metaTokenResponse = z.object({
  access_token: z.string().min(1),
}).passthrough();

const metaAccount = z.object({
  id: z.string().min(1),
  name: z.string().optional(),
  access_token: z.string().min(1),
}).passthrough();

const metaAccountsResponse = z.object({
  data: z.array(metaAccount),
  paging: z.object({ next: z.string().optional() }).optional(),
}).passthrough();

/** Exchange the authorization code for a short-lived user token. */
export async function exchangeMetaCode(
  code: string,
  app: MetaOAuthApp,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const url = `${GRAPH_ORIGIN}/${GRAPH_VERSION}/oauth/access_token`
    + `?client_id=${encodeURIComponent(app.appId)}`
    + `&redirect_uri=${encodeURIComponent(app.redirectUri)}`
    + `&client_secret=${encodeURIComponent(app.appSecret)}`
    + `&code=${encodeURIComponent(code)}`;
  const body = metaTokenResponse.safeParse(await graphJson(await graphFetch(url, fetchImpl)));
  if (!body.success) throw new Error('invalid meta token response');
  return body.data.access_token;
}

/** Exchange a short-lived user token for a long-lived one. */
export async function exchangeMetaLongLivedToken(
  shortLivedToken: string,
  app: MetaOAuthApp,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const url = `${GRAPH_ORIGIN}/${GRAPH_VERSION}/oauth/access_token`
    + '?grant_type=fb_exchange_token'
    + `&client_id=${encodeURIComponent(app.appId)}`
    + `&client_secret=${encodeURIComponent(app.appSecret)}`
    + `&fb_exchange_token=${encodeURIComponent(shortLivedToken)}`;
  const body = metaTokenResponse.safeParse(await graphJson(await graphFetch(url, fetchImpl)));
  if (!body.success) throw new Error('invalid meta token response');
  return body.data.access_token;
}

function nextPageUrl(next: string): string {
  let url: URL;
  try {
    url = new URL(next);
  } catch {
    throw new Error('invalid meta graph paging');
  }
  if (url.protocol !== 'https:' || url.hostname !== 'graph.facebook.com') {
    throw new Error('invalid meta graph paging');
  }
  return url.toString();
}

/** List every page the user granted, following Graph's paging.next links. */
export async function fetchMetaPages(
  userToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<MetaPage[]> {
  let url: string | undefined = `${GRAPH_ORIGIN}/${GRAPH_VERSION}/me/accounts`
    + '?fields=id,name,access_token'
    + `&access_token=${encodeURIComponent(userToken)}`;
  const seen = new Set<string>();
  const pages: MetaPage[] = [];

  while (url) {
    if (seen.has(url)) throw new Error('invalid meta graph paging');
    seen.add(url);
    const response = metaAccountsResponse.safeParse(await graphJson(await graphFetch(url, fetchImpl)));
    if (!response.success) throw new Error('invalid meta accounts response');
    for (const page of response.data.data) {
      pages.push({ id: page.id, name: page.name || page.id, accessToken: page.access_token });
    }
    url = response.data.paging?.next ? nextPageUrl(response.data.paging.next) : undefined;
  }
  return pages;
}

/** Subscribe a page to leadgen. 5xx, 429 and network failures are retryable. */
export async function subscribeMetaPage(
  pageId: string,
  pageToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const url = `${GRAPH_ORIGIN}/${GRAPH_VERSION}/${encodeURIComponent(pageId)}/subscribed_apps`
    + '?subscribed_fields=leadgen'
    + `&access_token=${encodeURIComponent(pageToken)}`;
  await graphFailure(await graphFetch(url, fetchImpl, { method: 'POST' }));
}
