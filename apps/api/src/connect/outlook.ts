import {
  createOutlookOAuthState,
  exchangeOutlookCode,
  fetchOutlookMailbox,
  outlookOAuthUrl,
  type GmailOAuthState,
  verifyOutlookOAuthState,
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

export type OutlookConnectConfig = {
  clientId?: string;
  clientSecret?: string;
  publicUrl?: string;
  secretsKey?: SecretKey;
  fetchImpl?: typeof fetch;
  origins?: readonly string[];
};

type OutlookRuntime = OAuthRuntime<OutlookConnectConfig> & {
  clientId: string;
  clientSecret: string;
};

const provider: OAuthConnectProvider<OutlookConnectConfig, GmailOAuthState, OutlookRuntime> = {
  name: 'outlook',
  notConfiguredError: 'outlook_not_configured',
  errorPage: oauthErrorPage('Outlook'),
  failureEvent: 'outlook_oauth_failed',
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
      redirectUri: `${config.publicUrl.replace(/\/$/, '')}/v1/connect/outlook/callback`,
    };
  },
  createState: ({ accountId, apiKeyId, runtime }) => createOutlookOAuthState({
    accountId,
    apiKeyId,
    secretsKey: runtime.secretsKey,
  }),
  authorizationUrl: ({ state, runtime }) => outlookOAuthUrl({
    clientId: runtime.clientId,
    redirectUri: runtime.redirectUri,
    state,
  }),
  verifyState: (raw, runtime) => verifyOutlookOAuthState(raw, runtime.secretsKey),
  complete: async ({ code, state, runtime, db }) => {
    const appCredentials = {
      clientId: runtime.clientId,
      clientSecret: runtime.clientSecret,
      redirectUri: runtime.redirectUri,
    };
    const tokens = await exchangeOutlookCode(code, appCredentials, runtime.fetchImpl);
    const email = await fetchOutlookMailbox(tokens.access_token, runtime.fetchImpl);
    // The first delta sync filters by connect time; after that the cursor is a deltaLink.
    const credentials = createConnectionCredential(JSON.stringify({
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token,
      expires_at: Date.now() + tokens.expires_in * 1000,
    }), runtime.secretsKey);

    await executeCommand(db, 'connection.link_email', {
      source: 'outlook',
      email,
      credentials,
      cursor: new Date().toISOString(),
      status: 'active',
    }, {
      accountId: state.account_id,
      actor: { type: 'integration', id: 'outlook_oauth' },
      correlationId: newId(),
    });
    return { html: MAILBOX_SUCCESS_PAGE, status: 200 };
  },
};

/** Plain routes: connect state is never exposed in the command OpenAPI. */
export function registerOutlookConnect(
  app: OpenAPIHono,
  db: Db,
  config: OutlookConnectConfig = {},
): void {
  registerOAuthConnect(app, db, config, provider);
}
