import {
  apiKeyCanConnect,
  authenticateApiKey,
  consumeOAuthNonce,
  type Db,
  type SecretKey,
} from '@temari/core';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { DEFAULT_ORIGINS, requestKey } from '../auth.ts';

export type OAuthConnectConfig = {
  publicUrl?: string;
  secretsKey?: SecretKey;
  fetchImpl?: typeof fetch;
  origins?: readonly string[];
};

export type OAuthRuntime<C extends OAuthConnectConfig> = C & {
  secretsKey: SecretKey;
  fetchImpl: typeof fetch;
  redirectUri: string;
};

export type OAuthState = {
  account_id: string;
  api_key_id: string;
  nonce: string;
  exp: number;
};

export type OAuthCallbackResult = { html: string; status: 200 | 400 };

export type OAuthConnectProvider<
  C extends OAuthConnectConfig,
  S extends OAuthState,
  R extends OAuthRuntime<C>,
> = {
  name: string;
  notConfiguredError: string;
  errorPage: string;
  failureEvent: string;
  configure(config: C): R | null;
  createState(input: { accountId: string; apiKeyId: string; runtime: R }): string;
  authorizationUrl(input: { state: string; runtime: R }): string;
  verifyState(raw: string | undefined, runtime: R): S | null;
  complete(input: { code: string; state: S; runtime: R; db: Db }): Promise<OAuthCallbackResult>;
};

export function oauthErrorPage(provider: string): string {
  return '<!doctype html><html lang="en"><head><meta charset="utf-8">'
    + '<title>Temari</title></head><body>'
    + `<p>We could not connect ${provider}. You can close this window.</p>`
    + `<p lang="es">No pudimos conectar ${provider}. Puedes cerrar esta ventana.</p>`
    + '</body></html>';
}

export const MAILBOX_SUCCESS_PAGE = '<!doctype html><html lang="en"><head><meta charset="utf-8">'
  + '<title>Temari</title></head><body>'
  + '<p>Mailbox connected. You can close this window.</p>'
  + '<p lang="es">Buzón conectado. Puedes cerrar esta ventana.</p>'
  + '</body></html>';

/** Shared start/callback flow: one auth check, one nonce check, one opaque HTML failure. */
export function registerOAuthConnect<
  C extends OAuthConnectConfig,
  S extends OAuthState,
  R extends OAuthRuntime<C>,
>(app: OpenAPIHono, db: Db, config: C, provider: OAuthConnectProvider<C, S, R>): void {
  const runtime = provider.configure(config);

  app.post(`/v1/connect/${provider.name}/start`, async (c) => {
    if (!runtime) return c.json({ error: provider.notConfiguredError }, 503);

    const apiKey = requestKey(c, config.origins ?? DEFAULT_ORIGINS);
    const authenticated = apiKey ? await authenticateApiKey(db, apiKey) : null;
    if (!authenticated) return c.json({ error: 'unauthorized' }, 401);
    if (!authenticated.scopes.includes('connections:write')) {
      return c.json({ error: 'forbidden' }, 403);
    }

    const state = provider.createState({
      accountId: authenticated.accountId,
      apiKeyId: authenticated.actor.id,
      runtime,
    });
    return c.json({ url: provider.authorizationUrl({ state, runtime }) }, 200);
  });

  app.get(`/v1/connect/${provider.name}/callback`, async (c) => {
    if (!runtime) return c.json({ error: provider.notConfiguredError }, 503);

    const code = c.req.query('code');
    if (c.req.query('error') || !code) return c.html(provider.errorPage, 400);

    const state = provider.verifyState(c.req.query('state'), runtime);
    if (!state) return c.html(provider.errorPage, 400);
    const fresh = await consumeOAuthNonce(db, state.nonce, state.exp);
    if (!fresh) return c.html(provider.errorPage, 400);
    if (!(await apiKeyCanConnect(db, state.api_key_id, state.account_id))) {
      return c.html(provider.errorPage, 400);
    }

    try {
      const result = await provider.complete({ code, state, runtime, db });
      return c.html(result.html, result.status);
    } catch {
      console.log(JSON.stringify({ event: provider.failureEvent }));
      return c.html(provider.errorPage, 400);
    }
  });
}
