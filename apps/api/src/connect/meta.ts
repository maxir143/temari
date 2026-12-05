import {
  exchangeMetaCode,
  exchangeMetaLongLivedToken,
  fetchMetaPages,
  createMetaOAuthState,
  metaOAuthUrl,
  verifyMetaOAuthState,
} from '@temari/adapters';
import {
  apiKeyCanConnect,
  authenticateApiKey,
  CommandError,
  consumeOAuthNonce,
  createConnectionCredential,
  executeCommand,
  newId,
  type Db,
  type SecretKey,
} from '@temari/core';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { DEFAULT_ORIGINS, requestKey } from '../auth.ts';

export type MetaConnectConfig = {
  appId?: string;
  appSecret?: string;
  publicUrl?: string;
  secretsKey?: SecretKey;
  fetchImpl?: typeof fetch;
  origins?: readonly string[];
};

type Configured = {
  appId: string;
  appSecret: string;
  redirectUri: string;
  secretsKey: SecretKey;
  fetchImpl: typeof fetch;
};

/** Fixed text: no code, state or token may reach the browser log or the HTML. */
const ERROR_PAGE = '<!doctype html><html lang="en"><head><meta charset="utf-8">'
  + '<title>Temari</title></head><body>'
  + '<p>We could not connect Meta. You can close this window.</p>'
  + '<p lang="es">No pudimos conectar Meta. Puedes cerrar esta ventana.</p>'
  + '</body></html>';

function successPage(count: number): string {
  return '<!doctype html><html lang="en"><head><meta charset="utf-8">'
    + '<title>Temari</title></head><body>'
    + `<p>Connected ${count} pages. You can close this window.</p>`
    + `<p lang="es">Se conectaron ${count} páginas. Puedes cerrar esta ventana.</p>`
    + '</body></html>';
}

function configure(config: MetaConnectConfig): Configured | null {
  if (!config.appId || !config.appSecret || !config.publicUrl || !config.secretsKey) return null;
  return {
    appId: config.appId,
    appSecret: config.appSecret,
    redirectUri: `${config.publicUrl.replace(/\/$/, '')}/v1/connect/meta/callback`,
    secretsKey: config.secretsKey,
    fetchImpl: config.fetchImpl ?? fetch,
  };
}

/** Plain routes: connect state is never exposed in the command OpenAPI. */
export function registerMetaConnect(
  app: OpenAPIHono,
  db: Db,
  config: MetaConnectConfig = {},
): void {
  const oauth = configure(config);

  app.post('/v1/connect/meta/start', async (c) => {
    if (!oauth) return c.json({ error: 'meta_not_configured' }, 503);

    const apiKey = requestKey(c, config.origins ?? DEFAULT_ORIGINS);
    const authenticated = apiKey ? await authenticateApiKey(db, apiKey) : null;
    if (!authenticated) return c.json({ error: 'unauthorized' }, 401);
    if (!authenticated.scopes.includes('connections:write')) {
      return c.json({ error: 'forbidden' }, 403);
    }

    const state = createMetaOAuthState({
      accountId: authenticated.accountId,
      apiKeyId: authenticated.actor.id,
      secretsKey: oauth.secretsKey,
    });
    return c.json({
      url: metaOAuthUrl({ appId: oauth.appId, redirectUri: oauth.redirectUri, state }),
    }, 200);
  });

  app.get('/v1/connect/meta/callback', async (c) => {
    if (!oauth) return c.json({ error: 'meta_not_configured' }, 503);

    const code = c.req.query('code');
    if (c.req.query('error') || !code) return c.html(ERROR_PAGE, 400);

    const state = verifyMetaOAuthState(c.req.query('state'), oauth.secretsKey);
    if (!state) return c.html(ERROR_PAGE, 400);

    const fresh = await consumeOAuthNonce(db, state.nonce, state.exp);
    if (!fresh) return c.html(ERROR_PAGE, 400);
    if (!(await apiKeyCanConnect(db, state.api_key_id, state.account_id))) {
      return c.html(ERROR_PAGE, 400);
    }

    let pages: Awaited<ReturnType<typeof fetchMetaPages>>;
    try {
      const app = { appId: oauth.appId, appSecret: oauth.appSecret, redirectUri: oauth.redirectUri };
      const shortLived = await exchangeMetaCode(code, app, oauth.fetchImpl);
      const longLived = await exchangeMetaLongLivedToken(shortLived, app, oauth.fetchImpl);
      pages = await fetchMetaPages(longLived, oauth.fetchImpl);
    } catch {
      console.log(JSON.stringify({ event: 'meta_oauth_failed' }));
      return c.html(ERROR_PAGE, 400);
    }

    let linked = 0;
    for (const page of pages) {
      try {
        await executeCommand(db, 'connection.link_meta_page', {
          page_id: page.id,
          page_name: page.name,
          credentials: createConnectionCredential(page.accessToken, oauth.secretsKey),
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
        return c.html(ERROR_PAGE, 400);
      }
    }
    return c.html(successPage(linked), 200);
  });
}
