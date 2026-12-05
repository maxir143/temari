import {
  exchangeMetaCode,
  exchangeMetaLongLivedToken,
  fetchMetaPages,
  createMetaOAuthState,
  metaOAuthUrl,
  type MetaOAuthState,
  verifyMetaOAuthState,
} from '@temari/adapters';
import {
  CommandError,
  createConnectionCredential,
  executeCommand,
  newId,
  type Db,
  type SecretKey,
} from '@temari/core';
import type { OpenAPIHono } from '@hono/zod-openapi';
import {
  oauthErrorPage,
  registerOAuthConnect,
  type OAuthConnectProvider,
  type OAuthRuntime,
} from './oauth.ts';

export type MetaConnectConfig = {
  appId?: string;
  appSecret?: string;
  publicUrl?: string;
  secretsKey?: SecretKey;
  fetchImpl?: typeof fetch;
  origins?: readonly string[];
};

type MetaRuntime = OAuthRuntime<MetaConnectConfig> & {
  appId: string;
  appSecret: string;
};

const ERROR_PAGE = oauthErrorPage('Meta');

function successPage(count: number): string {
  return '<!doctype html><html lang="en"><head><meta charset="utf-8">'
    + '<title>Temari</title></head><body>'
    + `<p>Connected ${count} pages. You can close this window.</p>`
    + `<p lang="es">Se conectaron ${count} páginas. Puedes cerrar esta ventana.</p>`
    + '</body></html>';
}

const provider: OAuthConnectProvider<MetaConnectConfig, MetaOAuthState, MetaRuntime> = {
  name: 'meta',
  notConfiguredError: 'meta_not_configured',
  errorPage: ERROR_PAGE,
  failureEvent: 'meta_oauth_failed',
  configure: (config) => {
    if (!config.appId || !config.appSecret || !config.publicUrl || !config.secretsKey) return null;
    return {
      ...config,
      appId: config.appId,
      appSecret: config.appSecret,
      secretsKey: config.secretsKey,
      fetchImpl: config.fetchImpl ?? fetch,
      redirectUri: `${config.publicUrl.replace(/\/$/, '')}/v1/connect/meta/callback`,
    };
  },
  createState: ({ accountId, apiKeyId, runtime }) => createMetaOAuthState({
    accountId,
    apiKeyId,
    secretsKey: runtime.secretsKey,
  }),
  authorizationUrl: ({ state, runtime }) => metaOAuthUrl({
    appId: runtime.appId,
    redirectUri: runtime.redirectUri,
    state,
  }),
  verifyState: (raw, runtime) => verifyMetaOAuthState(raw, runtime.secretsKey),
  complete: async ({ code, state, runtime, db }) => {
    const app = {
      appId: runtime.appId,
      appSecret: runtime.appSecret,
      redirectUri: runtime.redirectUri,
    };
    const shortLived = await exchangeMetaCode(code, app, runtime.fetchImpl);
    const longLived = await exchangeMetaLongLivedToken(shortLived, app, runtime.fetchImpl);
    const pages = await fetchMetaPages(longLived, runtime.fetchImpl);

    let linked = 0;
    for (const page of pages) {
      try {
        await executeCommand(db, 'connection.link_meta_page', {
          page_id: page.id,
          page_name: page.name,
          credentials: createConnectionCredential(page.accessToken, runtime.secretsKey),
        }, {
          accountId: state.account_id,
          actor: { type: 'integration', id: 'meta_oauth' },
          correlationId: newId(),
        });
        linked += 1;
      } catch (error) {
        // A page already linked to a different account is skipped, not a failed callback.
        if (error instanceof CommandError && error.code === 'forbidden') continue;
        console.log(JSON.stringify({ event: 'meta_oauth_link_failed' }));
        return { html: ERROR_PAGE, status: 400 };
      }
    }
    return { html: successPage(linked), status: 200 };
  },
};

/** Plain routes: connect state is never exposed in the command OpenAPI. */
export function registerMetaConnect(
  app: OpenAPIHono,
  db: Db,
  config: MetaConnectConfig = {},
): void {
  registerOAuthConnect(app, db, config, provider);
}
