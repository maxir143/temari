import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { GRAPH_VERSION } from './graph.ts';

export const META_OAUTH_SCOPES =
  'pages_show_list,pages_read_engagement,pages_manage_metadata,leads_retrieval,business_management';
export const META_OAUTH_TTL_MS = 10 * 60 * 1000;

const statePayload = z.object({
  account_id: z.string().min(1),
  api_key_id: z.string().min(1),
  exp: z.number().int(),
  nonce: z.string().min(1),
});

export type MetaOAuthState = z.infer<typeof statePayload>;

function digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/** Both inputs are sha256 digests, so both are 32 bytes and compare in constant time. */
function digestsEqual(left: string, right: string): boolean {
  return timingSafeEqual(digest(left), digest(right));
}

function sign(payload: string, secretsKey: string | Buffer): string {
  return createHmac('sha256', secretsKey).update(payload, 'utf8').digest('base64url');
}

export function createMetaOAuthState(input: {
  accountId: string;
  apiKeyId: string;
  secretsKey: string | Buffer;
  now?: number;
  nonce?: string;
}): string {
  const payload = {
    account_id: input.accountId,
    api_key_id: input.apiKeyId,
    exp: (input.now ?? Date.now()) + META_OAUTH_TTL_MS,
    nonce: input.nonce ?? randomBytes(16).toString('base64url'),
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${encoded}.${sign(encoded, input.secretsKey)}`;
}

/** Verify the HMAC and expiry. Never expose the state or the code in an error. */
export function verifyMetaOAuthState(
  state: string | undefined | null,
  secretsKey: string | Buffer,
  now: number = Date.now(),
): MetaOAuthState | null {
  if (typeof state !== 'string') return null;
  const separator = state.lastIndexOf('.');
  if (separator <= 0 || separator === state.length - 1) return null;

  const payload = state.slice(0, separator);
  const signature = state.slice(separator + 1);
  if (!digestsEqual(sign(payload, secretsKey), signature)) return null;

  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  const parsed = statePayload.safeParse(decoded);
  if (!parsed.success || parsed.data.exp <= now) return null;
  return parsed.data;
}

/** The authorization URL, with the redirect URI kept identical at token exchange. */
export function metaOAuthUrl(input: {
  appId: string;
  redirectUri: string;
  state: string;
}): string {
  return `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`
    + `?client_id=${encodeURIComponent(input.appId)}`
    + `&redirect_uri=${encodeURIComponent(input.redirectUri)}`
    + `&state=${encodeURIComponent(input.state)}`
    + `&scope=${META_OAUTH_SCOPES}`
    + '&response_type=code';
}
