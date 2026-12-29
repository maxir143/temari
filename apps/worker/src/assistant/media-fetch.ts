import { createHmac, randomUUID } from 'node:crypto';

/** Hosts are the only gate: private and loopback addresses are allowed on purpose, the deployer owns network safety. */
export type MediaPolicy = { allowedDomains: readonly string[]; httpsOnly: boolean };

export const MEDIA_MAX_BYTES = 25 * 1024 * 1024;
export const MEDIA_FETCH_TIMEOUT_MS = 10_000;
const MEDIA_MAX_REDIRECTS = 3;
const HOST_PATTERN = /^[a-z0-9-]+(\.[a-z0-9-]+)*$/;

export type MediaFailure = 'blocked' | 'http_error' | 'too_large' | 'timeout' | 'network';
export type MediaResult =
  | { ok: true; data: Uint8Array; mediaType: string | undefined }
  | { ok: false; reason: MediaFailure };

/** A bad entry throws: a wrong list must never read as "all allowed" or "none". */
export function mediaPolicyFromEnv(env: NodeJS.ProcessEnv): MediaPolicy {
  const allowedDomains = (env.MEDIA_ALLOWED_DOMAINS ?? '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase().replace(/\.$/, ''))
    .filter((entry) => entry !== '');
  for (const entry of allowedDomains) {
    if (!HOST_PATTERN.test(entry)) {
      throw new Error(`MEDIA_ALLOWED_DOMAINS entry "${entry}" must be a bare host name or IP (no scheme, path, port or *)`);
    }
  }
  return { allowedDomains, httpsOnly: env.MEDIA_HTTPS_ONLY === '1' };
}

/** Standard Webhooks signing: one v1 signature per secret, space separated. */
export function signMediaRequest(input: {
  url: string;
  secrets: readonly string[];
  id: string;
  timestamp: number;
}): Record<string, string> {
  if (input.secrets.length === 0) return {};
  const signed = `${input.id}.${input.timestamp}.${input.url}`;
  const signatures = input.secrets.map((secret) => {
    if (!secret.startsWith('whsec_')) throw new Error('invalid media secret');
    const key = Buffer.from(secret.slice('whsec_'.length), 'base64');
    return `v1,${createHmac('sha256', key).update(signed).digest('base64')}`;
  });
  return {
    'webhook-id': input.id,
    'webhook-timestamp': String(input.timestamp),
    'webhook-signature': signatures.join(' '),
  };
}

function allowedByPolicy(url: URL, policy: MediaPolicy): boolean {
  if (url.protocol !== 'https:' && (url.protocol !== 'http:' || policy.httpsOnly)) return false;
  if (policy.allowedDomains.length === 0) return true;
  const host = url.hostname.replace(/\.$/, '');
  return policy.allowedDomains.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

function mediaTypeOf(raw: string | null): string | undefined {
  const type = (raw ?? '').split(';')[0]!.trim().toLowerCase();
  return type === '' || type === 'application/octet-stream' ? undefined : type;
}

async function readCapped(body: ReadableStream<Uint8Array> | null): Promise<Uint8Array | 'too_large'> {
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MEDIA_MAX_BYTES) {
      await reader.cancel().catch(() => undefined);
      return 'too_large';
    }
    chunks.push(value);
  }
  const data = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return data;
}

/** Never throws. The url is never put in a result, because signed links are secrets. */
export async function fetchMedia(input: {
  url: string;
  policy: MediaPolicy;
  secrets: readonly string[];
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}): Promise<MediaResult> {
  const {
    policy, secrets, signal, fetchImpl = fetch, now = Date.now, timeoutMs = MEDIA_FETCH_TIMEOUT_MS,
  } = input;
  const deadline = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    let target = URL.parse(input.url);
    for (let hop = 0; ; hop += 1) {
      if (!target || !allowedByPolicy(target, policy)) return { ok: false, reason: 'blocked' };
      const headers: Record<string, string> = { 'user-agent': 'Temari-Media/1' };
      // Only the first hop is signed: a redirect target is a different host and must not get the signature.
      if (hop === 0) {
        Object.assign(headers, signMediaRequest({
          // The exact link the host sent: URL parsing can change its text, and the signature covers what the host signed.
          url: input.url,
          secrets,
          id: randomUUID(),
          timestamp: Math.floor(now() / 1000),
        }));
      }
      const response = await fetchImpl(target.href, {
        method: 'GET',
        headers,
        redirect: 'manual',
        signal: combined,
      });

      const location = response.headers.get('location');
      if (response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel().catch(() => undefined);
        if (hop >= MEDIA_MAX_REDIRECTS) return { ok: false, reason: 'http_error' };
        target = URL.parse(location, target);
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        return { ok: false, reason: 'http_error' };
      }
      if (Number(response.headers.get('content-length')) > MEDIA_MAX_BYTES) {
        await response.body?.cancel().catch(() => undefined);
        return { ok: false, reason: 'too_large' };
      }
      const data = await readCapped(response.body);
      if (data === 'too_large') return { ok: false, reason: 'too_large' };
      return { ok: true, data, mediaType: mediaTypeOf(response.headers.get('content-type')) };
    }
  } catch {
    return { ok: false, reason: combined.aborted ? 'timeout' : 'network' };
  }
}
