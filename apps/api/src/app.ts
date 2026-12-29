import { OpenAPIHono, createRoute } from '@hono/zod-openapi';
import { commands, LIMITS, queries, Scope, type CommandName, type QueryName } from '@temari/contracts';
import {
  authenticateApiKey,
  CommandError,
  COMMAND_ACCESS,
  executeCommand,
  executeQuery,
  newId,
  resolveAccount,
  type CommandContext,
  type Db,
  type Handler,
} from '@temari/core';
import { log, meter } from '@temari/core/telemetry';
import type { Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { bearerToken, isOperatorKey } from './auth.ts';
import { handleMcpRequest, MCP_PATH } from './mcp.ts';

const ErrorResponse = z.object({
  error: z.string(),
  reason: z.string().optional(),
  issues: z.array(z.unknown()).optional(),
});

const errorContent = { 'application/json': { schema: ErrorResponse } };

export type CreateAppOptions = {
  db: Db;
  operatorKey?: string;
  handlers?: Partial<Record<CommandName, Handler>>;
};

declare module 'hono' {
  interface ContextVariableMap {
    correlationId: string;
  }
}

const MAX_IDEMPOTENCY_KEY = 200;
// Documented only: the handlers read the raw headers, so these never reject a request themselves.
const ACCOUNT_HEADER = {
  'X-Account': z.string().optional().describe('Operator key only: act on this account.'),
};
const IDEMPOTENCY_HEADER = {
  'Idempotency-Key': z.string().min(1).max(MAX_IDEMPOTENCY_KEY).optional()
    .describe('Retry key for 24 h. Same key with another body is a 409.'),
};
const INPUT_REASONS = [
  'webhook_limit', 'event_type_invalid', 'url_blocked', 'already_configured', 'mcp_server_limit',
  'too soon', 'outside availability', 'slot taken', 'lead already has an appointment',
  'lead is trashed', 'lead is discarded', 'lead not found', 'lead required',
  'end must be after start', 'appointment has no lead', 'appointment not found',
  'playbook not found', 'property not found', 'every config_id must share one playbook',
  'zone_name_taken', 'zone_name_required', 'zone_members_required', 'zone_ref_mismatch',
  'lead not in handoff',
] as const;

type RequestAuth =
  | { ok: true; ctx: CommandContext }
  | { ok: false; status: 401 | 404; error: 'unauthorized' | 'account_not_found' };

export function createApp({ db, operatorKey, handlers }: CreateAppOptions) {
  const app = new OpenAPIHono({
    defaultHook: (result, c) => {
      if (!result.success) {
        return c.json({ error: 'invalid_input', issues: result.error.issues }, 400);
      }
    },
  });

  app.use('*', async (c, next) => {
    if (c.req.path === '/health') return next();
    const started = performance.now();
    const correlationId = c.req.header('x-request-id') ?? newId();
    c.set('correlationId', correlationId);
    await next();
    const durationMs = performance.now() - started;
    const method = c.req.method;
    const route = c.req.routePath || c.req.path;
    const status = c.res.status;
    log('info', 'http.request', {
      method,
      route,
      status,
      duration_ms: Math.round(durationMs),
      correlation_id: correlationId,
    });
    const currentMeter = meter();
    currentMeter.createCounter('temari.http.requests').add(1, { method, route, status });
    currentMeter.createHistogram('temari.http.duration').record(durationMs, { method, route, status });
  });

  // Bound JSON buffering before zod parses it. CSV imports need a larger ceiling.
  const defaultBodyLimit = bodyLimit({
    maxSize: LIMITS.bodyBytes,
    onError: (c) => c.json({ error: 'payload_too_large' }, 413),
  });
  const csvBodyLimit = bodyLimit({
    maxSize: LIMITS.csvBodyBytes,
    onError: (c) => c.json({ error: 'payload_too_large' }, 413),
  });
  const largeBodyPaths = new Set([
    '/v1/commands/csv_file.upload',
    MCP_PATH,
  ]);
  app.use('/v1/*', (c, next) => (
    largeBodyPaths.has(c.req.path)
      ? csvBodyLimit(c, next)
      : defaultBodyLimit(c, next)
  ));

  // One auth path for commands and queries: operator key or account API key.
  const requestContext = async (
    c: Context,
    correlationId: string,
  ): Promise<RequestAuth> => {
    const token = bearerToken(c);
    if (token && isOperatorKey(token, operatorKey)) {
      const actor = { type: 'operator' as const, id: 'operator' };
      const accountHeader = c.req.header('x-account');
      if (accountHeader === undefined) {
        return {
          ok: true,
          ctx: { accountId: null, actor, scopes: [], correlationId },
        };
      }
      const accountId = await resolveAccount(db, accountHeader);
      if (!accountId) return { ok: false, status: 404, error: 'account_not_found' };
      return {
        ok: true,
        ctx: { accountId, actor, scopes: [...Scope.options], correlationId },
      };
    }

    if (!token || !token.startsWith('tmr_')) {
      return { ok: false, status: 401, error: 'unauthorized' };
    }
    const authenticated = await authenticateApiKey(db, token);
    if (!authenticated) return { ok: false, status: 401, error: 'unauthorized' };
    return {
      ok: true,
      ctx: {
        accountId: authenticated.accountId,
        actor: authenticated.actor,
        scopes: authenticated.scopes,
        correlationId,
      },
    };
  };

  // MCP is a per-account tmr_ key surface only: no operator key, no browser origin.
  app.all(MCP_PATH, async (c) => {
    const token = bearerToken(c);
    if (!token || isOperatorKey(token, operatorKey) || !token.startsWith('tmr_')) {
      return c.json({ error: 'unauthorized' }, 401);
    }
    const authenticated = await authenticateApiKey(db, token);
    if (!authenticated) return c.json({ error: 'unauthorized' }, 401);
    return handleMcpRequest(
      db,
      c.req.raw,
      {
        accountId: authenticated.accountId,
        actor: authenticated.actor,
        scopes: authenticated.scopes,
        correlationId: c.get('correlationId'),
      },
      handlers,
    );
  });

  app.get('/health', async (c) => {
    c.header('Cache-Control', 'no-store');
    try {
      await db.execute('select 1');
      return c.json({ ok: true }, 200);
    } catch {
      log('error', 'health.check_failed');
      return c.json({ ok: false }, 503);
    }
  });

  for (const name of Object.keys(commands) as CommandName[]) {
    const access = COMMAND_ACCESS[name];
    if (access === 'internal') continue;
    const contract = commands[name];
    const responses = {
      200: {
        description: `Result of ${name}`,
        content: { 'application/json': { schema: contract.output } },
      },
      400: { description: 'Invalid input or code', content: errorContent },
      401: { description: 'Unauthorized', content: errorContent },
      403: { description: 'Forbidden', content: errorContent },
      409: { description: 'Conflict', content: errorContent },
      404: { description: 'Unknown command', content: errorContent },
      500: { description: 'Internal error', content: errorContent },
    };

    const route = createRoute({
      method: 'post',
      path: `/v1/commands/${name}`,
      description: contract.description,
      security: [{ bearerAuth: [] }],
      request: {
        headers: z.object({ ...IDEMPOTENCY_HEADER, ...ACCOUNT_HEADER }),
        body: {
          required: true,
          content: { 'application/json': { schema: contract.input } },
        },
      },
      responses,
    });

    app.openapi(route, async (c) => {
      const correlationId = c.get('correlationId');
      const idempotencyKey = c.req.header('Idempotency-Key');
      if (
        idempotencyKey !== undefined &&
        (idempotencyKey.length === 0 || idempotencyKey.length > MAX_IDEMPOTENCY_KEY)
      ) {
        return c.json({ error: 'invalid_input' }, 400);
      }

      let ctx: CommandContext;
      if (access === 'system') {
        return c.json({ error: 'forbidden' }, 403);
      }
      const authenticated = await requestContext(c, correlationId);
      if (!authenticated.ok) {
        return c.json({ error: authenticated.error }, authenticated.status);
      }
      ctx = authenticated.ctx;
      if (idempotencyKey !== undefined) ctx.idempotencyKey = idempotencyKey;

      const result = await executeCommand(db, name, c.req.valid('json'), ctx, handlers);
      return c.json(result as z.infer<typeof contract.output>, 200);
    });
  }

  for (const name of Object.keys(queries) as QueryName[]) {
    const contract = queries[name];
    const route = createRoute({
      method: 'post',
      path: `/v1/queries/${name}`,
      description: contract.description,
      security: [{ bearerAuth: [] }],
      request: {
        headers: z.object(ACCOUNT_HEADER),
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
      const authenticated = await requestContext(c, c.get('correlationId'));
      if (!authenticated.ok) {
        return c.json({ error: authenticated.error }, authenticated.status);
      }

      const result = await executeQuery(db, name, c.req.valid('json'), authenticated.ctx);
      return c.json(result as z.infer<typeof contract.output>, 200);
    });
  }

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
        case 'conflict':
          return c.json({ error: 'conflict', reason: error.message }, 409);
        case 'idempotency_conflict':
          return c.json({ error: 'idempotency_conflict' }, 409);
        case 'forbidden':
          return c.json({ error: 'forbidden' }, 403);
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
