import {
  EasyBrokerAuthError,
  EasyBrokerError,
  EasyBrokerRetryableError,
} from './types.ts';

export const EASYBROKER_PROD = 'https://api.easybroker.com/v1';
export const EASYBROKER_STAGING = 'https://api.stagingeb.com/v1';
const DEFAULT_RPS = 15;
const MAX_PAGE_SIZE = 50;
// Staging alone has thousands of properties; 200 pages at 50 rows keeps a full backfill bounded.
const MAX_PAGES = 200;
const MAX_ATTEMPTS = 3;

export type EasyBrokerResource =
  | 'properties'
  | 'listing_statuses'
  | 'contacts'
  | 'contact_requests';

export type EasyBrokerPage = { rows: unknown[]; nextUrl: string | null };

export type EasyBrokerClientOptions = {
  apiKey: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  /** Calls per second; capped at the documented 20/s, default 15/s. */
  requestsPerSecond?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

type Page = {
  pagination?: { next_page?: string | null } | null;
  content?: unknown[];
};

/** Error messages never include the key, request headers or response bodies. */
export class EasyBrokerClient {
  readonly #apiKey: string;
  readonly #base: URL;
  readonly #fetchImpl: typeof fetch;
  readonly #minIntervalMs: number;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #now: () => number;
  #lastCallAt: number | undefined;

  constructor(options: EasyBrokerClientOptions) {
    if (!options.apiKey) throw new EasyBrokerError('easybroker api key required');
    this.#apiKey = options.apiKey;
    const base = options.baseUrl ?? EASYBROKER_PROD;
    this.#base = parseUrl(base);
    if (this.#base.origin !== new URL(EASYBROKER_PROD).origin
      && this.#base.origin !== new URL(EASYBROKER_STAGING).origin) {
      throw new EasyBrokerError('easybroker base url not allowed');
    }
    const rps = options.requestsPerSecond ?? DEFAULT_RPS;
    if (!Number.isFinite(rps) || rps <= 0) throw new EasyBrokerError('invalid request rate');
    this.#minIntervalMs = 1000 / Math.min(rps, DEFAULT_RPS);
    this.#fetchImpl = options.fetchImpl ?? fetch;
    this.#sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.#now = options.now ?? Date.now;
  }

  /** One resumable page. A stored `nextUrl` is re-checked before the key is sent. */
  async page(
    resource: EasyBrokerResource,
    params: Record<string, string | number | undefined> = {},
    nextUrl?: string,
  ): Promise<EasyBrokerPage> {
    if (params.limit !== undefined && Number(params.limit) > MAX_PAGE_SIZE) {
      throw new EasyBrokerError('easybroker page size exceeds 50');
    }
    const url = new URL(`${this.#base.pathname.replace(/\/$/, '')}/${resource}`, this.#base);
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const listPath = url.pathname;
    // A resumed call gets its filters from the stored link, with current params winning.
    const merged = new URLSearchParams(nextUrl ? new URL(nextUrl).searchParams : undefined);
    for (const [key, value] of url.searchParams) merged.set(key, value);
    const filters = [...merged.entries()].filter(([key]) => key !== 'page');
    const target = nextUrl ? checkedNext(nextUrl, this.#base.origin, listPath, filters) : url.toString();
    const body = await this.#getJson(target);
    if (!isRecord(body)) throw new EasyBrokerError(`easybroker ${resource}: invalid page`);
    const rows = body.content;
    if (!Array.isArray(rows)) throw new EasyBrokerError(`easybroker ${resource}: invalid content`);
    const pagination = isRecord(body.pagination) ? body.pagination : undefined;
    const link = pagination?.next_page;
    return {
      rows,
      nextUrl: typeof link === 'string' && link
        ? checkedNext(link, this.#base.origin, listPath, filters)
        : null,
    };
  }

  /** Convenience for bounded callers that do not need resumable progress. */
  async list(
    resource: EasyBrokerResource, params: Record<string, string | number | undefined> = {},
  ): Promise<unknown[]> {
    const rows: unknown[] = [];
    let nextUrl: string | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const result = await this.page(resource, params, nextUrl);
      rows.push(...result.rows);
      if (!result.nextUrl) return rows;
      nextUrl = result.nextUrl;
    }
    throw new EasyBrokerError('easybroker page limit exceeded');
  }

  async getProperty(publicId: string): Promise<unknown> {
    return this.#get(`/properties/${encodeURIComponent(publicId)}`);
  }

  async getContact(id: string | number): Promise<unknown> {
    return this.#get(`/contacts/${encodeURIComponent(String(id))}`);
  }

  async #get(path: string): Promise<unknown> {
    const url = new URL(`${this.#base.pathname.replace(/\/$/, '')}${path}`, this.#base);
    return this.#getJson(url.toString());
  }

  async #getJson(url: string): Promise<unknown> {
    checkedNext(url, this.#base.origin, this.#base.pathname.replace(/\/$/, ''));
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      await this.#spaceCalls();
      let response: Response;
      try {
        response = await this.#fetchImpl(url, {
          headers: { 'X-Authorization': this.#apiKey },
          // Fetch strips Authorization on cross-origin redirects but keeps custom headers.
          redirect: 'error',
        });
      } catch {
        throw new EasyBrokerRetryableError('easybroker network failure');
      }
      if (response.status === 401 || response.status === 403) {
        throw new EasyBrokerAuthError(response.status);
      }
      if (response.status === 429 || response.status >= 500) {
        if (attempt === MAX_ATTEMPTS) {
          throw new EasyBrokerRetryableError(`easybroker status ${response.status}`, response.status);
        }
        await this.#sleep(retryDelay(response, attempt));
        continue;
      }
      if (!response.ok) throw new EasyBrokerError(`easybroker status ${response.status}`);
      try {
        return await response.json();
      } catch {
        // A body-read failure is a transport problem: retrying the stream can recover it.
        throw new EasyBrokerRetryableError('easybroker invalid json');
      }
    }
    throw new EasyBrokerRetryableError('easybroker retry exhausted');
  }

  async #spaceCalls(): Promise<void> {
    const at = this.#now();
    // Reserve the slot synchronously so concurrent callers cannot share it.
    const slot = this.#lastCallAt === undefined
      ? at
      : Math.max(at, this.#lastCallAt + this.#minIntervalMs);
    this.#lastCallAt = slot;
    const wait = slot - at;
    if (wait > 0) await this.#sleep(wait);
  }
}

function parseUrl(value: string): URL {
  try {
    return new URL(value);
  } catch {
    throw new EasyBrokerError('invalid base url');
  }
}

/** Vendor-controlled links are a trust boundary: never send the key to another host, verb or resource. */
function checkedNext(
  value: string,
  origin: string,
  path?: string,
  filters?: Array<[string, string]>,
): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new EasyBrokerError('easybroker invalid next_page');
  }
  if (url.origin !== origin) throw new EasyBrokerError('easybroker next_page host rejected');
  if (path && url.pathname !== path && !url.pathname.startsWith(`${path}/`)) {
    throw new EasyBrokerError('easybroker next_page resource rejected');
  }
  for (const [key, filter] of filters ?? []) url.searchParams.set(key, filter);
  return url.toString();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const MAX_RETRY_DELAY_MS = 30_000;

function retryDelay(response: Response, attempt: number): number {
  const header = response.headers.get('Retry-After');
  const seconds = header !== null ? Number(header) : Number.NaN;
  const backoff = 250 * 2 ** (attempt - 1);
  const delay = Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : backoff;
  return Math.min(delay, MAX_RETRY_DELAY_MS);
}
