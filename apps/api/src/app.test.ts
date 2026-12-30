import { CommandError, COMMAND_ACCESS, type Db } from '@temari/core';
import { createTestAccount, createTestDb, schema } from '@temari/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app.ts';
import { MCP_PATH } from './mcp.ts';

const json = { 'Content-Type': 'application/json' };
const OPERATOR_KEY = 'operator-secret';
const accountInput = {
  name: 'Test broker',
  country: 'MX',
  timezone: 'America/Mexico_City',
};

type Issue = { api_key_id: string; api_key: string; prefix: string };
type Created = { api_key_id: string; api_key: string; account_id: string };

function stubDb(overrides: Record<string, unknown>): Db {
  return overrides as unknown as Db;
}

describe('api app', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: ReturnType<typeof createApp>;

  beforeEach(async () => {
    db = await createTestDb();
    app = createApp({ db, operatorKey: OPERATOR_KEY });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const operator = { ...json, Authorization: `Bearer ${OPERATOR_KEY}` };

  it('logs one http.request line with the matched route and none for /health', async () => {
    const log = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await app.request('/health');
    expect(log).not.toHaveBeenCalled();

    const res = await app.request('/v1/commands/account.create?ignored=query', {
      method: 'POST',
      headers: { ...json, 'x-request-id': 'corr-1' },
      body: JSON.stringify({ ...accountInput, email: 'nadie@ejemplo.test' }),
    });
    expect(res.status).toBe(401);
    expect(log).toHaveBeenCalledOnce();
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
      level: 'info',
      event: 'http.request',
      method: 'POST',
      route: '/v1/commands/account.create',
      status: 401,
      duration_ms: expect.any(Number),
      correlation_id: 'corr-1',
    });
  });

  it('reports health with a working database', async () => {
    const res = await app.request('/health');

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ ok: true });
  });

  it('rejects an oversized body before parsing it', async () => {
    const body = JSON.stringify({
      name: 'Test broker',
      padding: 'a'.repeat(1_100_000),
    });
    const res = await app.request('/v1/commands/account.create', {
      method: 'POST', headers: operator, body,
    });

    expect(res.status).toBe(413);
    expect((await res.json() as { error?: string }).error).toBe('payload_too_large');
  });

  it('lets the operator create an account and its new key work on a query', async () => {
    const res = await app.request('/v1/commands/account.create', {
      method: 'POST',
      headers: operator,
      body: JSON.stringify({ ...accountInput, email: 'Nueva@Ejemplo.Test' }),
    });
    expect(res.status).toBe(200);
    const created = (await res.json()) as Created;
    expect(created.api_key).toMatch(/^tmr_/);
    expect(created.account_id).toEqual(expect.any(String));

    const me = await app.request('/v1/queries/account.me', {
      method: 'POST',
      headers: { ...json, Authorization: `Bearer ${created.api_key}` },
      body: '{}',
    });
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({
      account: { id: created.account_id, email: 'nueva@ejemplo.test', name: 'Test broker' },
      scopes: expect.arrayContaining(['leads:read', 'leads:write', 'apikeys:write']),
    });
  });

  it('lets the operator act on an account via X-Account email in any case', async () => {
    const { accountId } = await createTestAccount(db, { email: 'Owner@Example.Test' });
    const res = await app.request('/v1/commands/lead.ingest', {
      method: 'POST',
      headers: { ...operator, 'X-Account': 'OWNER@example.TEST' },
      body: JSON.stringify({
        name: 'Ana',
        contacts: [{ kind: 'phone', value: '55 1234 5678' }],
        source: 'api',
      }),
    });
    expect(res.status).toBe(200);
    const leadId = ((await res.json()) as { lead_id: string }).lead_id;
    const [lead] = await db.select().from(schema.leads);
    expect(lead).toMatchObject({ id: leadId, accountId });
  });

  it('returns 404 for an unknown X-Account', async () => {
    const res = await app.request('/v1/queries/lead.list', {
      method: 'POST',
      headers: { ...operator, 'X-Account': 'missing@ejemplo.test' },
      body: '{}',
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'account_not_found' });
  });

  it('rejects a wrong operator key with 401', async () => {
    const res = await app.request('/v1/commands/account.create', {
      method: 'POST',
      headers: { ...json, Authorization: 'Bearer operator-secreX' },
      body: JSON.stringify({ ...accountInput, email: 'nadie@ejemplo.test' }),
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'unauthorized' });
  });

  it('forbids an operator without X-Account from account-scoped queries', async () => {
    const res = await app.request('/v1/queries/lead.list', {
      method: 'POST',
      headers: operator,
      body: '{}',
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'forbidden' });
  });

  it('rejects the operator key on the MCP endpoint', async () => {
    const res = await app.request(MCP_PATH, {
      method: 'POST',
      headers: { ...json, Accept: 'application/json, text/event-stream', Authorization: `Bearer ${OPERATOR_KEY}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'unauthorized' });
  });

  it('treats any non-tmr bearer as unauthorized when no operator key is configured', async () => {
    const noOperator = createApp({ db });
    for (const authorization of ['Bearer operator-secret', 'Bearer bad-key', 'Bearer tmr_missing']) {
      const res = await noOperator.request('/v1/commands/account.create', {
        method: 'POST',
        headers: { ...json, Authorization: authorization },
        body: JSON.stringify({ ...accountInput, email: 'nadie@ejemplo.test' }),
      });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: 'unauthorized' });
    }
  });

  it('returns 409 conflict when account.create repeats an email', async () => {
    const body = JSON.stringify({ ...accountInput, email: 'duplicada@ejemplo.test' });
    expect((await app.request('/v1/commands/account.create', {
      method: 'POST', headers: operator, body,
    })).status).toBe(200);

    const second = await app.request('/v1/commands/account.create', {
      method: 'POST', headers: operator, body,
    });
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({ error: 'conflict', reason: 'account_exists' });
  });

  it('authenticates scoped commands with the key and rejects missing or bad keys', async () => {
    const key = (await createTestAccount(db)).apiKey;
    const headers = { ...json, Authorization: `Bearer ${key}` };
    const body = JSON.stringify({ name: 'ops', scopes: ['leads:read'] });

    const authorized = await app.request('/v1/commands/apikey.issue', {
      method: 'POST',
      headers,
      body,
    });
    expect(authorized.status).toBe(200);

    for (const authorization of [undefined, 'Bearer bad-key', `Bearer ${key}x`]) {
      const res = await app.request('/v1/commands/apikey.issue', {
        method: 'POST',
        headers: authorization ? { ...json, Authorization: authorization } : json,
        body,
      });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: 'unauthorized' });
    }
  });

  it('creates one lead for repeated lead.ingest calls with the same phone', async () => {
    const key = (await createTestAccount(db)).apiKey;
    const headers = { ...json, Authorization: `Bearer ${key}` };
    const body = JSON.stringify({
      name: 'Ana',
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
    });

    const first = await app.request('/v1/commands/lead.ingest', { method: 'POST', headers, body });
    const second = await app.request('/v1/commands/lead.ingest', { method: 'POST', headers, body });

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect((await first.json()) as { created: boolean }).toMatchObject({ created: true });
    expect((await second.json()) as { created: boolean }).toMatchObject({ created: false });
    expect(await db.select().from(schema.leads)).toHaveLength(1);
  });

  it('rejects a generated command route when the key lacks the scope', async () => {
    const { apiKey: ownerKey } = await createTestAccount(db);
    const ownerHeaders = { ...json, Authorization: `Bearer ${ownerKey}` };

    const issued = await app.request('/v1/commands/apikey.issue', {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ name: 'readonly', scopes: ['leads:read'] }),
    });
    expect(issued.status).toBe(200);
    const limited = (await issued.json()) as Issue;

    const forbidden = await app.request('/v1/commands/secret.remove', {
      method: 'POST',
      headers: { ...json, Authorization: `Bearer ${limited.api_key}` },
      body: JSON.stringify({ secret_id: '018f0000-0000-7000-8000-00000000000a' }),
    });
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toEqual({ error: 'forbidden' });
  });

  it('gives csv_file.upload the CSV body limit, not the default one', async () => {
    const key = (await createTestAccount(db)).apiKey;
    const headers = { ...json, Authorization: `Bearer ${key}` };
    // Over the 1 MB default, under the 6 MB CSV ceiling: only the route's own limit passes it.
    const res = await app.request('/v1/commands/csv_file.upload', {
      method: 'POST',
      headers,
      body: JSON.stringify({ csv: 'a'.repeat(1_500_000) }),
    });

    expect(res.status).toBe(400);
    expect((await res.json() as { error?: string }).error).toBe('invalid_input');
  });

  it('does not publish internal command routes', async () => {
    for (const [name, access] of Object.entries(COMMAND_ACCESS)) {
      const res = await app.request(`/v1/commands/${name}`, {
        method: 'POST',
        headers: json,
        body: '{}',
      });
      if (access === 'internal') expect(res.status).toBe(404);
    }
  });

  it('refuses to replay a one-time secret for the same Idempotency-Key', async () => {
    const key = (await createTestAccount(db)).apiKey;
    const headers = {
      ...json,
      Authorization: `Bearer ${key}`,
      'Idempotency-Key': 'issue-once',
    };
    const body = JSON.stringify({ name: 'ops', scopes: ['leads:read'] });

    const first = await app.request('/v1/commands/apikey.issue', { method: 'POST', headers, body });
    const second = await app.request('/v1/commands/apikey.issue', { method: 'POST', headers, body });
    const firstBody = (await first.json()) as Issue;

    expect(first.status).toBe(200);
    expect(firstBody.api_key).toMatch(/^tmr_/);
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({ error: 'idempotency_conflict' });

    const stored = await db.select().from(schema.idempotencyKeys);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.result).toBeNull();
    expect(JSON.stringify(stored)).not.toContain(firstBody.api_key);

    const tooLong = await app.request('/v1/commands/apikey.issue', {
      method: 'POST',
      headers: { ...headers, 'Idempotency-Key': 'x'.repeat(201) },
      body,
    });
    expect(tooLong.status).toBe(400);
  });

  it('refuses a repeated Idempotency-Key with another body and replays the same body', async () => {
    const key = (await createTestAccount(db)).apiKey;
    const headers = { ...json, Authorization: `Bearer ${key}`, 'Idempotency-Key': 'setting-once' };
    const post = (setting: string) => app.request('/v1/commands/account.first_contact_set', {
      method: 'POST',
      headers,
      body: JSON.stringify({ setting }),
    });

    expect((await post('auto')).status).toBe(200);
    const other = await post('off');
    expect(other.status).toBe(409);
    expect(await other.json()).toEqual({ error: 'idempotency_conflict' });
    const replay = await post('auto');
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({ setting: 'auto' });
  });

  it('documents Idempotency-Key on commands and X-Account on commands and queries in OpenAPI', async () => {
    const doc = (await (await app.request('/openapi.json')).json()) as {
      paths?: Record<string, Record<string, { parameters?: { name: string; in: string }[] }>>;
    };
    const names = (path: string) => (doc.paths?.[path]?.post?.parameters ?? [])
      .filter((parameter) => parameter.in === 'header')
      .map((parameter) => parameter.name);

    expect(names('/v1/commands/account.first_contact_set')).toEqual(
      expect.arrayContaining(['Idempotency-Key', 'X-Account']),
    );
    expect(names('/v1/queries/lead.get')).toEqual(['X-Account']);
  });

  it('rejects a key without the required scope and a revoked key', async () => {
    const ownerKey = (await createTestAccount(db)).apiKey;
    const ownerHeaders = { ...json, Authorization: `Bearer ${ownerKey}` };
    const issued = await app.request('/v1/commands/apikey.issue', {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ name: 'readonly', scopes: ['leads:read'] }),
    });
    expect(issued.status).toBe(200);
    const limited = (await issued.json()) as Issue;

    const escalation = await app.request('/v1/commands/apikey.issue', {
      method: 'POST',
      headers: { ...json, Authorization: `Bearer ${limited.api_key}` },
      body: JSON.stringify({ name: 'escalate', scopes: ['apikeys:write'] }),
    });
    expect(escalation.status).toBe(403);
    expect(await escalation.json()).toEqual({ error: 'forbidden' });

    const revoked = await app.request('/v1/commands/apikey.revoke', {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ api_key_id: limited.api_key_id }),
    });
    expect(revoked.status).toBe(200);

    const afterRevoke = await app.request('/v1/commands/apikey.issue', {
      method: 'POST',
      headers: { ...json, Authorization: `Bearer ${limited.api_key}` },
      body: JSON.stringify({ name: 'after-revoke', scopes: ['leads:read'] }),
    });
    expect(afterRevoke.status).toBe(401);
    expect(await afterRevoke.json()).toEqual({ error: 'unauthorized' });
  });

  it('returns 400 with issues for an invalid body', async () => {
    const key = (await createTestAccount(db)).apiKey;
    const res = await app.request('/v1/commands/lead.ingest', {
      method: 'POST',
      headers: { ...json, Authorization: `Bearer ${key}` },
      body: JSON.stringify({ name: 'Ana', contacts: [], source: 'not-a-source' }),
    });
    const body = (await res.json()) as { error?: string; issues?: unknown[] };

    expect(res.status).toBe(400);
    expect(body.error).toBe('invalid_input');
    expect(body.issues?.length).toBeGreaterThan(0);
  });

  it('returns a specific reason for an invalid webhook event type', async () => {
    const key = (await createTestAccount(db)).apiKey;
    const res = await app.request('/v1/commands/webhook.create', {
      method: 'POST',
      headers: { ...json, Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        url: 'https://hooks.example.com/temari',
        event_types: ['temari.not_a_real_event.v1'],
      }),
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'invalid_input',
      reason: 'event_type_invalid',
      issues: [],
    });
  });

  it('returns a specific reason when the playbook has no active version', async () => {
    const key = (await createTestAccount(db)).apiKey;
    const res = await app.request('/v1/commands/lead.ingest', {
      method: 'POST',
      headers: { ...json, Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        name: 'Ana',
        contacts: [{ kind: 'phone', value: '55 1234 5678' }],
        source: 'api',
        playbook: 'property_visit',
      }),
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'invalid_input',
      reason: 'playbook not found',
      issues: [],
    });
  });

  it('returns a specific reason for a blocked webhook URL', async () => {
    const key = (await createTestAccount(db)).apiKey;
    const res = await app.request('/v1/commands/webhook.create', {
      method: 'POST',
      headers: { ...json, Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        url: 'http://127.0.0.1/x',
        event_types: ['temari.lead.ingested.v1'],
      }),
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'invalid_input',
      reason: 'url_blocked',
      issues: [],
    });
  });

  it('returns a specific reason when the active webhook limit is reached', async () => {
    const key = (await createTestAccount(db)).apiKey;
    const headers = { ...json, Authorization: `Bearer ${key}` };
    const create = (url: string) => app.request('/v1/commands/webhook.create', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        url,
        event_types: ['temari.lead.ingested.v1'],
      }),
    });

    for (let i = 0; i < 10; i++) {
      expect((await create(`https://hook${i}.example.com/hook`)).status).toBe(200);
    }
    const refused = await create('https://hook-limit.example.com/hook');

    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({
      error: 'invalid_input',
      reason: 'webhook_limit',
      issues: [],
    });
  });

  it('returns a specific reason when an appointment is booked too soon', async () => {
    const { apiKey: key } = await createTestAccount(db);
    const headers = { ...json, Authorization: `Bearer ${key}` };
    const ingested = await app.request('/v1/commands/lead.ingest', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'Ana',
        contacts: [{ kind: 'phone', value: '55 1234 5678' }],
        source: 'api',
      }),
    });
    expect(ingested.status).toBe(200);
    const lead = (await ingested.json()) as { lead_id: string };
    const startsAt = new Date(Date.now() + 30 * 60_000).toISOString();

    const res = await app.request('/v1/commands/appointment.book', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        lead_id: lead.lead_id,
        starts_at: startsAt,
      }),
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'invalid_input',
      reason: 'too soon',
      issues: [],
    });
  });

  it('returns a specific reason when an MCP server name is already configured', async () => {
    const key = (await createTestAccount(db)).apiKey;
    const headers = { ...json, Authorization: `Bearer ${key}` };
    const create = () => app.request('/v1/commands/mcp_server.create', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'inmobiliaria',
        url: 'https://mcp.inmobiliaria-ejemplo.mx/mcp',
      }),
    });

    expect((await create()).status).toBe(200);
    const refused = await create();

    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({
      error: 'invalid_input',
      reason: 'already_configured',
      issues: [],
    });
  });

  it('returns a specific reason when the MCP server limit is reached', async () => {
    const key = (await createTestAccount(db)).apiKey;
    const headers = { ...json, Authorization: `Bearer ${key}` };
    const create = (name: string) => app.request('/v1/commands/mcp_server.create', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name,
        url: 'https://mcp.inmobiliaria-ejemplo.mx/mcp',
      }),
    });

    for (let i = 0; i < 10; i++) {
      expect((await create(`host${i}`)).status).toBe(200);
    }
    const refused = await create('host-limit');

    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({
      error: 'invalid_input',
      reason: 'mcp_server_limit',
      issues: [],
    });
  });

  it('returns a specific reason when a zone name is already taken', async () => {
    const key = (await createTestAccount(db)).apiKey;
    const headers = { ...json, Authorization: `Bearer ${key}` };
    const upsert = (name: string) => app.request('/v1/commands/zone.upsert', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name,
        members: [{ city: 'Ciudad de México' }],
      }),
    });

    expect((await upsert('Zona Centro')).status).toBe(200);
    const refused = await upsert('Zona Centro');

    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({
      error: 'invalid_input',
      reason: 'zone_name_taken',
      issues: [],
    });
  });

  it('returns 400 with a fixed issue for malformed or empty JSON bodies', async () => {
    for (const body of ['{"email":', '']) {
      const res = await app.request('/v1/commands/account.create', {
        method: 'POST',
        headers: operator,
        body,
      });

      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({
        error: 'invalid_input',
        issues: [{ message: 'Malformed JSON body' }],
      });
    }
  });

  it('returns 415 for an unsupported Content-Type', async () => {
    const res = await app.request('/v1/commands/account.create', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', Authorization: `Bearer ${OPERATOR_KEY}` },
      body: JSON.stringify({ ...accountInput, email: 'nadie@ejemplo.test' }),
    });

    expect(res.status).toBe(415);
    expect(await res.json()).toEqual({ error: 'unsupported_media_type' });
  });

  it('publishes generated paths, bearer security and error responses in OpenAPI', async () => {
    const res = await app.request('/openapi.json');
    const doc = (await res.json()) as {
      openapi?: string;
      info?: { title?: string };
      paths?: Record<string, Record<string, { security?: unknown[]; responses?: Record<string, unknown> }>>;
      components?: { securitySchemes?: Record<string, unknown> };
    };

    expect(res.status).toBe(200);
    expect(doc.openapi).toMatch(/^3\.1\./);
    expect(doc.info?.title).toBe('Temari API');
    expect(doc.components?.securitySchemes).toHaveProperty('bearerAuth');
    for (const [name, access] of Object.entries(COMMAND_ACCESS)) {
      const path = `/v1/commands/${name}`;
      if (access === 'internal') {
        expect(doc.paths).not.toHaveProperty(path);
      } else {
        expect(doc.paths).toHaveProperty(path);
        expect(doc.paths?.[path]?.post?.security).toEqual([{ bearerAuth: [] }]);
        for (const status of ['200', '400', '401', '403', '404', '409', '500']) {
          expect(doc.paths?.[path]?.post?.responses?.[status]).toBeDefined();
        }
      }
    }
    expect(doc.paths).not.toHaveProperty('/v1/commands/auth.otp_request');
    expect(doc.paths).not.toHaveProperty('/v1/commands/waitlist.join');
  });

  it('reports a database failure on /health without leaking details', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const failingApp = createApp({
      db: stubDb({
        execute: async () => {
          throw new Error('secret-db-detail');
        },
      }),
      operatorKey: OPERATOR_KEY,
    });

    const res = await failingApp.request('/health');
    const text = await res.text();
    expect(res.status).toBe(503);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(JSON.parse(text)).toEqual({ ok: false });
    expect(text).not.toContain('secret-db-detail');
  });

  it('returns a generic 500 when a command throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const failingApp = createApp({
      db: stubDb({
        transaction: async () => {
          throw new Error('secret-command-detail');
        },
      }),
      operatorKey: OPERATOR_KEY,
    });

    const res = await failingApp.request('/v1/commands/account.create', {
      method: 'POST',
      headers: operator,
      body: JSON.stringify({ ...accountInput, email: 'nadie@ejemplo.test' }),
    });
    const text = await res.text();
    expect(res.status).toBe(500);
    expect(JSON.parse(text)).toEqual({ error: 'internal' });
    expect(text).not.toContain('secret-command-detail');
  });

  it('maps CommandError codes without leaking their messages', async () => {
    const cases = [
      { code: 'unknown_command', status: 404, error: 'unknown_command' },
      { code: 'forbidden', status: 403, error: 'forbidden' },
      { code: 'invalid_input', status: 400, error: 'invalid_input' },
      { code: 'idempotency_conflict', status: 409, error: 'idempotency_conflict' },
      { code: 'not_found', status: 404, error: 'not_found' },
    ] as const;

    for (const c of cases) {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const failingApp = createApp({
        db: stubDb({
          transaction: async () => {
            throw new CommandError(c.code, 'secret-command-message', [
              { path: ['email'], message: 'bad' },
            ]);
          },
        }),
        operatorKey: OPERATOR_KEY,
      });

      const res = await failingApp.request('/v1/commands/account.create', {
        method: 'POST',
        headers: operator,
        body: JSON.stringify({ ...accountInput, email: 'nadie@ejemplo.test' }),
      });
      const text = await res.text();
      const body = JSON.parse(text) as { error?: string; issues?: unknown[] };
      expect(res.status).toBe(c.status);
      expect(body.error).toBe(c.error);
      expect(text).not.toContain('secret-command-message');
      if (c.code === 'invalid_input') {
        expect(body.issues).toHaveLength(1);
        expect(Object.keys(body).sort()).toEqual(['error', 'issues']);
      }
    }
  });
});
