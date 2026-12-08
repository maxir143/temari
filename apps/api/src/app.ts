import { OpenAPIHono, createRoute } from '@hono/zod-openapi';
import { commands, queries, type CommandName, type QueryName } from '@temari/contracts';
import {
  authenticateApiKey,
  CommandError,
  COMMAND_ACCESS,
  executeCommand,
  executeQuery,
  newId,
  type CommandContext,
  type Db,
  type Handler,
} from '@temari/core';
import type { Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { setCookie } from 'hono/cookie';
import { cors } from 'hono/cors';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { DEFAULT_ORIGINS, expireStaleSession, requestKey, SESSION_COOKIE, sessionCookieOptions } from './auth.ts';
import { registerGmailConnect, type GmailConnectConfig } from './connect/gmail.ts';
import { registerMetaConnect, type MetaConnectConfig } from './connect/meta.ts';
import { registerOutlookConnect, type OutlookConnectConfig } from './connect/outlook.ts';
import { registerGoogleAdsInbound, type GoogleAdsInboundConfig } from './inbound/google-ads.ts';
import { registerMetaLeadAdsInbound, type MetaInboundConfig } from './inbound/meta-lead-ads.ts';
import { registerTwilioInbound, type TwilioInboundConfig } from './inbound/twilio.ts';

const ErrorResponse = z.object({
  error: z.string(),
  issues: z.array(z.unknown()).optional(),
});

const errorContent = { 'application/json': { schema: ErrorResponse } };

export type CreateAppOptions = {
  db: Db;
  web?: { origins?: readonly string[]; secureCookie?: boolean };
  meta?: MetaInboundConfig & MetaConnectConfig;
  googleAds?: GoogleAdsInboundConfig;
  gmail?: GmailConnectConfig;
  outlook?: OutlookConnectConfig;
  twilio?: TwilioInboundConfig;
  handlers?: Partial<Record<CommandName, Handler>>;
};

const RATE_LIMIT = 10;
const RATE_WINDOW_MS = 60_000;
const MAX_IDEMPOTENCY_KEY = 200;
const SEND_BLOCK_REASONS = [
  'opted_out', 'opt_out_pending', 'assistant_paused', 'template_required',
] as const;
const INPUT_REASONS = ['webhook_limit', 'event_type_invalid', 'url_blocked'] as const;

// shortcut: per-process memory, move to Postgres or the proxy when the API runs >1 replica
function createRateLimiter() {
  const hits = new Map<string, number>();
  let currentWindow = -1;
  return (client: string): boolean => {
    const window = Math.floor(Date.now() / RATE_WINDOW_MS);
    if (window !== currentWindow) {
      hits.clear();
      currentWindow = window;
    }
    const count = hits.get(client) ?? 0;
    if (count >= RATE_LIMIT) return false;
    hits.set(client, count + 1);
    return true;
  };
}

// shortcut: socket address only, trust the proxy header once a reverse proxy sets it
function clientIp(env: unknown): string {
  const incomingEnv = env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined;
  return incomingEnv?.incoming?.socket?.remoteAddress ?? 'unknown';
}

export function createApp({
  db, meta, googleAds, gmail, outlook, twilio, web, handlers,
}: CreateAppOptions) {
  const origins = web?.origins ?? DEFAULT_ORIGINS;
  const secureCookie = web?.secureCookie ?? false;
  const app = new OpenAPIHono({
    defaultHook: (result, c) => {
      if (!result.success) {
        return c.json({ error: 'invalid_input', issues: result.error.issues }, 400);
      }
    },
  });

  const allowPublicRequest = createRateLimiter();

  // Bound JSON buffering before zod parses it. CSV imports need a larger ceiling.
  const defaultBodyLimit = bodyLimit({
    maxSize: 1_000_000,
    onError: (c) => c.json({ error: 'payload_too_large' }, 413),
  });
  const csvBodyLimit = bodyLimit({
    maxSize: 6_000_000,
    onError: (c) => c.json({ error: 'payload_too_large' }, 413),
  });
  app.use('/v1/*', (c, next) => (
    c.req.path === '/v1/commands/lead.import_csv'
      ? csvBodyLimit(c, next)
      : defaultBodyLimit(c, next)
  ));

  const allowCors = cors({
    origin: [...origins],
    credentials: true,
    allowHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'X-Request-Id'],
    allowMethods: ['POST', 'OPTIONS'],
  });
  // The landing page needs the waitlist form, but no cookie and no credentialed CORS.
  const allowPublicJoinCors = cors({
    origin: '*',
    credentials: false,
    allowHeaders: ['Content-Type', 'Idempotency-Key', 'X-Request-Id'],
    allowMethods: ['POST', 'OPTIONS'],
  });
  // An unknown origin gets no credentialed CORS headers for panel/auth routes.
  app.use('/v1/*', async (c, next) => {
    if (c.req.path === '/v1/commands/waitlist.join') return allowPublicJoinCors(c, next);
    const origin = c.req.header('Origin');
    if (origin && origins.includes(origin)) return allowCors(c, next);
    return next();
  });

  // One auth path for commands, queries and connect starts: bearer key or session cookie.
  const requestContext = async (
    c: Context,
    correlationId: string,
  ): Promise<CommandContext | null> => {
    const apiKey = requestKey(c, origins);
    const authenticated = apiKey ? await authenticateApiKey(db, apiKey) : null;
    if (!authenticated) return null;
    return {
      accountId: authenticated.accountId,
      actor: authenticated.actor,
      scopes: authenticated.scopes,
      correlationId,
    };
  };

  app.get('/health', async (c) => {
    try {
      await db.execute('select 1');
      return c.json({ ok: true }, 200);
    } catch {
      console.error('health check failed');
      return c.json({ ok: false }, 503);
    }
  });

  for (const name of Object.keys(commands) as CommandName[]) {
    const access = COMMAND_ACCESS[name];
    if (access === 'internal') continue;
    const contract = commands[name];
    const isPublic = access === 'public';
    const responses = {
      200: {
        description: `Result of ${name}`,
        content: { 'application/json': { schema: contract.output } },
      },
      400: { description: 'Invalid input or code', content: errorContent },
      ...(isPublic
        ? {}
        : {
            401: { description: 'Unauthorized', content: errorContent },
            403: { description: 'Forbidden', content: errorContent },
            409: { description: 'Idempotency conflict', content: errorContent },
          }),
      404: { description: 'Unknown command', content: errorContent },
      ...(name === 'auth.otp_verify'
        ? {
            409: { description: 'Account choice required', content: errorContent },
            422: { description: 'Account required', content: errorContent },
          }
        : { 422: { description: 'Send blocked by policy', content: errorContent } }),
      ...(isPublic ? { 429: { description: 'Rate limited', content: errorContent } } : {}),
      500: { description: 'Internal error', content: errorContent },
    };

    const route = createRoute({
      method: 'post',
      path: `/v1/commands/${name}`,
      ...(isPublic ? {} : { security: [{ bearerAuth: [] }] }),
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: contract.input } },
        },
      },
      responses,
    });

    app.openapi(route, async (c) => {
      const correlationId = c.req.header('x-request-id') ?? newId();
      const idempotencyKey = c.req.header('Idempotency-Key');
      if (
        idempotencyKey !== undefined &&
        (idempotencyKey.length === 0 || idempotencyKey.length > MAX_IDEMPOTENCY_KEY)
      ) {
        return c.json({ error: 'invalid_input' }, 400);
      }

      let ctx: CommandContext;

      if (isPublic) {
        if (!allowPublicRequest(`${name}:${clientIp(c.env)}`)) {
          return c.json({ error: 'rate_limited' }, 429);
        }
        ctx = {
          accountId: null,
          actor: { type: 'system', id: 'anonymous' },
          correlationId,
        };
      } else if (access === 'system') {
        return c.json({ error: 'forbidden' }, 403);
      } else {
        const authenticated = await requestContext(c, correlationId);
        if (!authenticated) {
          expireStaleSession(c, secureCookie);
          return c.json({ error: 'unauthorized' }, 401);
        }
        ctx = authenticated;
      }
      if (idempotencyKey !== undefined) ctx.idempotencyKey = idempotencyKey;

      const result = await executeCommand(db, name, c.req.valid('json'), ctx, handlers);
      const sessionLogin = name === 'auth.otp_verify'
        && (c.req.valid('json') as { session?: boolean }).session === true;
      if (sessionLogin) {
        const { api_key, ...body } = result as { api_key?: string } & Record<string, unknown>;
        if (api_key) setCookie(c, SESSION_COOKIE, api_key, sessionCookieOptions(secureCookie));
        return c.json(body as z.infer<typeof contract.output>, 200);
      }
      if (name === 'auth.logout') {
        setCookie(c, SESSION_COOKIE, '', { ...sessionCookieOptions(secureCookie), maxAge: 0 });
      }
      return c.json(result as z.infer<typeof contract.output>, 200);
    });
  }

  for (const name of Object.keys(queries) as QueryName[]) {
    const contract = queries[name];
    const route = createRoute({
      method: 'post',
      path: `/v1/queries/${name}`,
      security: [{ bearerAuth: [] }],
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: contract.input } },
        },
      },
      responses: {
        200: {
          description: `Result of ${name}`,
          content: { 'application/json': { schema: contract.output } },
        },
        400: { description: 'Invalid input', content: errorContent },
        401: { description: 'Unauthorized', content: errorContent },
        403: { description: 'Forbidden', content: errorContent },
        ...(name === 'lead.get'
          ? { 404: { description: 'Lead not found', content: errorContent } }
          : {}),
        500: { description: 'Internal error', content: errorContent },
      },
    });

    app.openapi(route, async (c) => {
      const ctx = await requestContext(c, c.req.header('x-request-id') ?? newId());
      if (!ctx) {
        expireStaleSession(c, secureCookie);
        return c.json({ error: 'unauthorized' }, 401);
      }

      const result = await executeQuery(db, name, c.req.valid('json'), ctx);
      return c.json(result as z.infer<typeof contract.output>, 200);
    });
  }

  // The platform key already arrives with the Meta config in server.ts.
  registerGoogleAdsInbound(app, db, { secretsKey: googleAds?.secretsKey ?? meta?.secretsKey });
  registerMetaLeadAdsInbound(app, db, meta);
  registerMetaConnect(app, db, { ...meta, origins });
  registerGmailConnect(app, db, { ...gmail, origins });
  registerOutlookConnect(app, db, { ...outlook, origins });
  registerTwilioInbound(app, db, twilio);

  app.onError((error, c) => {
    if (error instanceof CommandError) {
      switch (error.code) {
        case 'invalid_input': {
          const issues = Array.isArray(error.issues) ? error.issues : [];
          const reason = INPUT_REASONS.find((value) => value === error.message);
          return c.json(
            reason ? { error: 'invalid_input', reason, issues } : { error: 'invalid_input', issues },
            400,
          );
        }
        case 'invalid_code':
          return c.json({ error: 'invalid_code' }, 400);
        case 'account_required':
          return c.json({ error: 'account_required' }, 422);
        case 'signup_not_approved':
          return c.json({ error: 'signup_not_approved' }, 403);
        case 'account_choice_required':
          return c.json({ error: 'account_choice_required' }, 409);
        case 'idempotency_conflict':
          return c.json({ error: 'idempotency_conflict' }, 409);
        case 'forbidden':
          return c.json({ error: 'forbidden' }, 403);
        case 'send_blocked': {
          const reason = SEND_BLOCK_REASONS.find((value) => value === error.message);
          return c.json(reason ? { error: 'send_blocked', reason } : { error: 'send_blocked' }, 422);
        }
        case 'unknown_command':
          return c.json({ error: 'unknown_command' }, 404);
        case 'not_found':
          return c.json({ error: 'not_found' }, 404);
      }
      console.error('command failed');
      return c.json({ error: 'internal' }, 500);
    }
    if (error instanceof HTTPException) {
      if (error.status === 415) {
        return c.json({ error: 'unsupported_media_type' }, 415);
      }
      if (error.status === 400) {
        return c.json(
          { error: 'invalid_input', issues: [{ message: 'Malformed JSON body' }] },
          400,
        );
      }
      return c.json({ error: 'http_error' }, error.status);
    }
    console.error('command failed');
    return c.json({ error: 'internal' }, 500);
  });

  app.openAPIRegistry.registerComponent('securitySchemes', 'bearerAuth', {
    type: 'http',
    scheme: 'bearer',
    bearerFormat: 'tmr_',
  });

  app.get('/openapi.json', (c) =>
    c.json(
      app.getOpenAPI31Document({
        openapi: '3.1.0',
        info: { title: 'Temari API', version: '0.0.0' },
      }),
    ),
  );

  return app;
}
