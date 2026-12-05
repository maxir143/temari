import {
  createGmailOAuthState,
  exchangeGmailCode,
  fetchGmailProfile,
  gmailOAuthUrl,
  verifyGmailOAuthState,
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

export type GmailConnectConfig = {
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
  + '<p>We could not connect Gmail. You can close this window.</p>'
  + '<p lang="es">No pudimos conectar Gmail. Puedes cerrar esta ventana.</p>'
  + '</body></html>';

const SUCCESS_PAGE = '<!doctype html><html lang="en"><head><meta charset="utf-8">'
  + '<title>Temari</title></head><body>'
  + '<p>Mailbox connected. You can close this window.</p>'
  + '<p lang="es">Buzón conectado. Puedes cerrar esta ventana.</p>'
  + '</body></html>';

function configure(config: GmailConnectConfig): Configured | null {
  if (!config.clientId || !config.clientSecret || !config.publicUrl || !config.secretsKey) return null;
  return {
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    redirectUri: `${config.publicUrl.replace(/\/$/, '')}/v1/connect/gmail/callback`,
    secretsKey: config.secretsKey,
    fetchImpl: config.fetchImpl ?? fetch,
  };
}

/** Plain routes: connect state is never exposed in the command OpenAPI. */
export function registerGmailConnect(
  app: OpenAPIHono,
  db: Db,
  config: GmailConnectConfig = {},
): void {
  const oauth = configure(config);

  app.post('/v1/connect/gmail/start', async (c) => {
    if (!oauth) return c.json({ error: 'gmail_not_configured' }, 503);

    const apiKey = requestKey(c, config.origins ?? DEFAULT_ORIGINS);
    const authenticated = apiKey ? await authenticateApiKey(db, apiKey) : null;
    if (!authenticated) return c.json({ error: 'unauthorized' }, 401);
    if (!authenticated.scopes.includes('connections:write')) {
      return c.json({ error: 'forbidden' }, 403);
    }

    const state = createGmailOAuthState({
      accountId: authenticated.accountId,
      apiKeyId: authenticated.actor.id,
      secretsKey: oauth.secretsKey,
    });
    return c.json({
      url: gmailOAuthUrl({ clientId: oauth.clientId, redirectUri: oauth.redirectUri, state }),
    }, 200);
  });

  app.get('/v1/connect/gmail/callback', async (c) => {
    if (!oauth) return c.json({ error: 'gmail_not_configured' }, 503);

    const code = c.req.query('code');
    if (c.req.query('error') || !code) return c.html(ERROR_PAGE, 400);

    const state = verifyGmailOAuthState(c.req.query('state'), oauth.secretsKey);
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
      const tokens = await exchangeGmailCode(code, appCredentials, oauth.fetchImpl);
      const profile = await fetchGmailProfile(tokens.access_token, oauth.fetchImpl);
      const credentials = createConnectionCredential(JSON.stringify({
        access_token: tokens.access_token,
        ...(tokens.refresh_token ? { refresh_token: tokens.refresh_token } : {}),
        expires_at: Date.now() + tokens.expires_in * 1000,
      }), oauth.secretsKey);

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
      return c.html(SUCCESS_PAGE, 200);
    } catch {
      console.log(JSON.stringify({ event: 'gmail_oauth_failed' }));
      return c.html(ERROR_PAGE, 400);
    }
  });
}
