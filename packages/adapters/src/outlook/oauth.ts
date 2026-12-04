import {
  createGmailOAuthState,
  GMAIL_OAUTH_TTL_MS,
  verifyGmailOAuthState,
  type GmailOAuthState,
} from '../gmail/oauth.ts';

/** One signed, single-use state pattern for both email providers. */
export const OUTLOOK_OAUTH_SCOPES = 'offline_access Mail.Read Mail.Send User.Read';
export const OUTLOOK_OAUTH_TTL_MS = GMAIL_OAUTH_TTL_MS;

export type OutlookOAuthState = GmailOAuthState;

export function createOutlookOAuthState(
  input: Parameters<typeof createGmailOAuthState>[0],
): string {
  return createGmailOAuthState(input);
}

export function verifyOutlookOAuthState(
  state: string | undefined | null,
  secretsKey: string | Buffer,
  now: number = Date.now(),
): OutlookOAuthState | null {
  return verifyGmailOAuthState(state, secretsKey, now);
}

export function outlookOAuthUrl(input: {
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  return 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize'
    + `?client_id=${encodeURIComponent(input.clientId)}`
    + '&response_type=code'
    + `&redirect_uri=${encodeURIComponent(input.redirectUri)}`
    + '&response_mode=query'
    + `&scope=${encodeURIComponent(OUTLOOK_OAUTH_SCOPES)}`
    + `&state=${encodeURIComponent(input.state)}`;
}
