import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

export const GMAIL_OAUTH_SCOPES =
  'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send';
export const GMAIL_OAUTH_TTL_MS = 10 * 60 * 1000;

const statePayload = z.object({
  account_id: z.string().min(1),
  api_key_id: z.string().min(1),
  exp: z.number().int(),
  nonce: z.string().min(1),
});

export type GmailOAuthState = z.infer<typeof statePayload>;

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

/** The same signed, single-use state pattern as Meta connect; no secret reaches the URL log. */
export function createGmailOAuthState(input: {
  accountId: string;
  apiKeyId: string;
  secretsKey: string | Buffer;
  now?: number;
  nonce?: string;
}): string {
  const payload = {
    account_id: input.accountId,
    api_key_id: input.apiKeyId,
    exp: (input.now ?? Date.now()) + GMAIL_OAUTH_TTL_MS,
    nonce: input.nonce ?? randomBytes(16).toString('base64url'),
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${encoded}.${sign(encoded, input.secretsKey)}`;
}

export function verifyGmailOAuthState(
  state: string | undefined | null,
  secretsKey: string | Buffer,
  now: number = Date.now(),
): GmailOAuthState | null {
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

export function gmailOAuthUrl(input: {
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  return 'https://accounts.google.com/o/oauth2/v2/auth'
    + `?client_id=${encodeURIComponent(input.clientId)}`
    + `&redirect_uri=${encodeURIComponent(input.redirectUri)}`
    + '&response_type=code'
    + `&scope=${encodeURIComponent(GMAIL_OAUTH_SCOPES)}`
    + '&access_type=offline'
    + '&prompt=consent'
    + `&state=${encodeURIComponent(input.state)}`;
}
