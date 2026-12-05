import {
  createGmailOAuthState,
  exchangeGmailCode,
  fetchGmailProfile,
  gmailOAuthUrl,
  type GmailOAuthState,
  verifyGmailOAuthState,
} from '@temari/adapters';
import {
  createConnectionCredential,
  executeCommand,
  newId,
  type Db,
  type SecretKey,
} from '@temari/core';
import type { OpenAPIHono } from '@hono/zod-openapi';
import {
  MAILBOX_SUCCESS_PAGE,
  oauthErrorPage,
  registerOAuthConnect,
  type OAuthConnectProvider,
  type OAuthRuntime,
} from './oauth.ts';

export type GmailConnectConfig = {
  clientId?: string;
  clientSecret?: string;
  publicUrl?: string;
  secretsKey?: SecretKey;
  fetchImpl?: typeof fetch;
  origins?: readonly string[];
};

type GmailRuntime = OAuthRuntime<GmailConnectConfig> & {
  clientId: string;
  clientSecret: string;
};

const provider: OAuthConnectProvider<GmailConnectConfig, GmailOAuthState, GmailRuntime> = {
  name: 'gmail',
  notConfiguredError: 'gmail_not_configured',
  errorPage: oauthErrorPage('Gmail'),
  failureEvent: 'gmail_oauth_failed',
  configure: (config) => {
    if (!config.clientId || !config.clientSecret || !config.publicUrl || !config.secretsKey) {
      return null;
    }
    return {
      ...config,
      clientId: config.clientId,
      clientSecret: config.clientSecret,
      secretsKey: config.secretsKey,
      fetchImpl: config.fetchImpl ?? fetch,
      redirectUri: `${config.publicUrl.replace(/\/$/, '')}/v1/connect/gmail/callback`,
    };
  },
  createState: ({ accountId, apiKeyId, runtime }) => createGmailOAuthState({
    accountId,
    apiKeyId,
    secretsKey: runtime.secretsKey,
  }),
  authorizationUrl: ({ state, runtime }) => gmailOAuthUrl({
    clientId: runtime.clientId,
    redirectUri: runtime.redirectUri,
    state,
  }),
  verifyState: (raw, runtime) => verifyGmailOAuthState(raw, runtime.secretsKey),
  complete: async ({ code, state, runtime, db }) => {
    const appCredentials = {
      clientId: runtime.clientId,
      clientSecret: runtime.clientSecret,
      redirectUri: runtime.redirectUri,
    };
    const tokens = await exchangeGmailCode(code, appCredentials, runtime.fetchImpl);
    const profile = await fetchGmailProfile(tokens.access_token, runtime.fetchImpl);
    const credentials = createConnectionCredential(JSON.stringify({
      access_token: tokens.access_token,
      ...(tokens.refresh_token ? { refresh_token: tokens.refresh_token } : {}),
      expires_at: Date.now() + tokens.expires_in * 1000,
    }), runtime.secretsKey);

    await executeCommand(db, 'connection.link_email', {
      email: profile.emailAddress,
      credentials,
      cursor: profile.historyId,
      status: 'active',
    }, {
      accountId: state.account_id,
      actor: { type: 'integration', id: 'gmail_oauth' },
      correlationId: newId(),
    });
    return { html: MAILBOX_SUCCESS_PAGE, status: 200 };
  },
};

/** Plain routes: connect state is never exposed in the command OpenAPI. */
export function registerGmailConnect(
  app: OpenAPIHono,
  db: Db,
  config: GmailConnectConfig = {},
): void {
  registerOAuthConnect(app, db, config, provider);
}
