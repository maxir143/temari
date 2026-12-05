import {
  createOutlookOAuthState,
  exchangeOutlookCode,
  fetchOutlookMailbox,
  outlookOAuthUrl,
  verifyOutlookOAuthState,
} from '@temari/adapters';
import {
  apiKeyCanConnect,
  authenticateApiKey,
  consumeOAuthNonce,
  createConnectionCredential,
  executeCommand,
  newId,
  type Db,
  type SecretKey,
} from '@temari/core';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { DEFAULT_ORIGINS, requestKey } from '../auth.ts';

export type OutlookConnectConfig = {
  clientId?: string;
  clientSecret?: string;
  publicUrl?: string;
  secretsKey?: SecretKey;
  fetchImpl?: typeof fetch;
  origins?: readonly string[];
};

type Configured = {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  secretsKey: SecretKey;
  fetchImpl: typeof fetch;
};

/** Fixed text: no code, state, token or mailbox address may reach the browser log or HTML. */
const ERROR_PAGE = '<!doctype html><html lang="en"><head><meta charset="utf-8">'
  + '<title>Temari</title></head><body>'
  + '<p>We could not connect Outlook. You can close this window.</p>'
  + '<p lang="es">No pudimos conectar Outlook. Puedes cerrar esta ventana.</p>'
  + '</body></html>';

const SUCCESS_PAGE = '<!doctype html><html lang="en"><head><meta charset="utf-8">'
  + '<title>Temari</title></head><body>'
  + '<p>Mailbox connected. You can close this window.</p>'
  + '<p lang="es">Buzón conectado. Puedes cerrar esta ventana.</p>'
  + '</body></html>';

function configure(config: OutlookConnectConfig): Configured | null {
  if (!config.clientId || !config.clientSecret || !config.publicUrl || !config.secretsKey) return null;
  return {
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    redirectUri: `${config.publicUrl.replace(/\/$/, '')}/v1/connect/outlook/callback`,
    secretsKey: config.secretsKey,
    fetchImpl: config.fetchImpl ?? fetch,
  };
}

/** Plain routes: connect state is never exposed in the command OpenAPI. */
export function registerOutlookConnect(
  app: OpenAPIHono,
  db: Db,
  config: OutlookConnectConfig = {},
): void {
  const oauth = configure(config);

  app.post('/v1/connect/outlook/start', async (c) => {
    if (!oauth) return c.json({ error: 'outlook_not_configured' }, 503);

    const apiKey = requestKey(c, config.origins ?? DEFAULT_ORIGINS);
    const authenticated = apiKey ? await authenticateApiKey(db, apiKey) : null;
    if (!authenticated) return c.json({ error: 'unauthorized' }, 401);
    if (!authenticated.scopes.includes('connections:write')) {
      return c.json({ error: 'forbidden' }, 403);
    }

    const state = createOutlookOAuthState({
      accountId: authenticated.accountId,
      apiKeyId: authenticated.actor.id,
      secretsKey: oauth.secretsKey,
    });
    return c.json({
      url: outlookOAuthUrl({ clientId: oauth.clientId, redirectUri: oauth.redirectUri, state }),
    }, 200);
  });

  app.get('/v1/connect/outlook/callback', async (c) => {
    if (!oauth) return c.json({ error: 'outlook_not_configured' }, 503);

    const code = c.req.query('code');
    if (c.req.query('error') || !code) return c.html(ERROR_PAGE, 400);

    const state = verifyOutlookOAuthState(c.req.query('state'), oauth.secretsKey);
    if (!state) return c.html(ERROR_PAGE, 400);

    const fresh = await consumeOAuthNonce(db, state.nonce, state.exp);
    if (!fresh) return c.html(ERROR_PAGE, 400);
    if (!(await apiKeyCanConnect(db, state.api_key_id, state.account_id))) {
      return c.html(ERROR_PAGE, 400);
    }

    try {
      const appCredentials = {
        clientId: oauth.clientId,
        clientSecret: oauth.clientSecret,
        redirectUri: oauth.redirectUri,
      };
      const tokens = await exchangeOutlookCode(code, appCredentials, oauth.fetchImpl);
      const email = await fetchOutlookMailbox(tokens.access_token, oauth.fetchImpl);
      // The first delta sync filters by connect time; after that the cursor is a deltaLink.
      const credentials = createConnectionCredential(JSON.stringify({
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        expires_at: Date.now() + tokens.expires_in * 1000,
      }), oauth.secretsKey);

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
      return c.html(SUCCESS_PAGE, 200);
    } catch {
      console.log(JSON.stringify({ event: 'outlook_oauth_failed' }));
      return c.html(ERROR_PAGE, 400);
    }
  });
}
