import { authOtpRequestedV1 } from '@temari/contracts';
import { CommandError, COMMAND_ACCESS, executeCommand, type Db } from '@temari/core';
import { outbox, schema } from '@temari/core/testing';;
import { createTestDb } from '@temari/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app.ts';

const EMAIL = 'broker@temari.local';
const json = { 'Content-Type': 'application/json' };
const account = { name: 'Test broker', country: 'MX', timezone: 'America/Mexico_City' };
const systemCtx = { accountId: null, actor: { type: 'system', id: 'test_runner' }, correlationId: 'setup' } as const;

type Signup = { api_key: string; account_id: string; user_id: string; created: boolean };
type Issue = { api_key_id: string; api_key: string; prefix: string };

function stubDb(overrides: Record<string, unknown>): Db {
  return overrides as unknown as Db;
}

describe('api app', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: ReturnType<typeof createApp>;

  beforeEach(async () => {
    db = await createTestDb();
    app = createApp({ db });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  async function otpRequest(email: string = EMAIL, headers: Record<string, string> = {}) {
    return app.request('/v1/commands/auth.otp_request', {
      method: 'POST',
      headers: { ...json, ...headers },
      body: JSON.stringify({ email }),
    });
  }

  async function otpCode(): Promise<string> {
    const events = await db.select().from(outbox);
    const event = events.find((row) => row.type === 'temari.auth.otp_requested.v1');
    return authOtpRequestedV1.data.parse(event?.envelope.data).code;
  }

  async function otpVerify(input: Record<string, unknown>, headers: Record<string, string> = {}) {
    return app.request('/v1/commands/auth.otp_verify', {
      method: 'POST',
      headers: { ...json, ...headers },
      body: JSON.stringify(input),
    });
  }

  async function signup(email: string = EMAIL): Promise<Signup> {
    await executeCommand(db, 'waitlist.join', { email }, systemCtx);
    expect((await otpRequest(email)).status).toBe(200);
    const code = await otpCode();
    const res = await otpVerify({ email, code, account });
    expect(res.status).toBe(200);
    return (await res.json()) as Signup;
  }

  it('reports health with a working database', async () => {
    const res = await app.request('/health');

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('rejects an oversized public body before parsing it', async () => {
    const body = JSON.stringify({
      email: EMAIL,
      padding: 'a'.repeat(1_100_000),
    });
    const res = await app.request('/v1/commands/auth.otp_request', {
      method: 'POST', headers: json, body,
    });

    expect(res.status).toBe(413);
    expect((await res.json() as { error?: string }).error).toBe('payload_too_large');
  });

  it('signs up through public OTP commands and returns a fresh api key', async () => {
    await executeCommand(db, 'waitlist.join', { email: EMAIL }, systemCtx);
    expect((await otpRequest(EMAIL, { 'x-request-id': 'req_123' })).status).toBe(200);
    const code = await otpCode();
    expect(code).toMatch(/^[0-9]{6}$/);

    const res = await otpVerify({ email: EMAIL, code, account });
    const body = (await res.json()) as Signup;

    expect(res.status).toBe(200);
    expect(body).toMatchObject({ api_key: expect.stringMatching(/^tmr_/), created: true });
    expect(body.account_id).toEqual(expect.any(String));

    const events = await db.select().from(outbox);
    const otpEvent = events.find((row) => row.type === 'temari.auth.otp_requested.v1');
    const accountEvent = events.find((row) => row.type === 'temari.account.created.v1');
    expect(otpEvent?.accountId).toBeNull();
    expect(otpEvent?.envelope.temariactor).toEqual({ type: 'system', id: 'anonymous' });
    expect(otpEvent?.envelope.temaricorrelation).toBe('req_123');
    expect(accountEvent?.accountId).toBe(body.account_id);
  });

  it('authenticates scoped commands with the key and rejects missing or bad keys', async () => {
    const key = (await signup()).api_key;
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
    const key = (await signup()).api_key;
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
    const { api_key: ownerKey } = await signup();
    const ownerHeaders = { ...json, Authorization: `Bearer ${ownerKey}` };

    const issued = await app.request('/v1/commands/apikey.issue', {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ name: 'readonly', scopes: ['leads:read'] }),
    });
    expect(issued.status).toBe(200);
    const limited = (await issued.json()) as Issue;

    const forbidden = await app.request('/v1/commands/connection.create', {
      method: 'POST',
      headers: { ...json, Authorization: `Bearer ${limited.api_key}` },
      body: JSON.stringify({ source: 'api', name: 'Inbound' }),
    });
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toEqual({ error: 'forbidden' });
  });

  it('gives csv_file.upload the CSV body limit, not the default one', async () => {
    const key = (await signup()).api_key;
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

  it('returns 400 invalid_code for a wrong code', async () => {
    expect((await otpRequest()).status).toBe(200);
    const code = await otpCode();
    const wrong = code === '000000' ? '111111' : '000000';

    const res = await otpVerify({ email: EMAIL, code: wrong, account });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_code' });
  });

  it('returns 422 when a new user verifies without an account', async () => {
    await executeCommand(db, 'waitlist.join', { email: EMAIL }, systemCtx);
    expect((await otpRequest()).status).toBe(200);
    const code = await otpCode();

    const res = await otpVerify({ email: EMAIL, code });

    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'account_required' });
  });

  it('refuses to replay a one-time secret for the same Idempotency-Key', async () => {
    const key = (await signup()).api_key;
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

  it('does not let spoofed x-forwarded-for values bypass the public rate limit', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-03-02T10:00:05Z'));
    const body = JSON.stringify({ email: EMAIL });
    const send = (forwarded: string, remoteAddress = '203.0.113.9') =>
      app.request(
        '/v1/commands/auth.otp_request',
        {
          method: 'POST',
          headers: { ...json, 'x-forwarded-for': forwarded },
          body,
        },
        { incoming: { socket: { remoteAddress } } },
      );

    for (let i = 0; i < 10; i += 1) {
      expect((await send(`198.51.100.${i}`)).status).toBe(200);
    }

    const limited = await send('203.0.113.10');
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: 'rate_limited' });

    const otherSocket = await send('203.0.113.10', '203.0.113.11');
    expect(otherSocket.status).toBe(200);
  });

  it('rejects a key without the required scope and a revoked key', async () => {
    const ownerKey = (await signup()).api_key;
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

  it('cannot reach a scoped command through a public route', async () => {
    for (const path of [
      '/v1/commands/auth.otp_request/../apikey.issue',
      '/v1/commands/auth.otp_request/%2e%2e/apikey.issue',
    ]) {
      const res = await app.request(path, {
        method: 'POST',
        headers: json,
        body: JSON.stringify({ email: EMAIL, name: 'ops', scopes: ['apikeys:write'] }),
      });
      expect([401, 404]).toContain(res.status);
    }

    const res = await app.request('/v1/commands/auth.otp_request', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({
        email: EMAIL,
        command: 'apikey.issue',
        name: 'ops',
        scopes: ['apikeys:write'],
      }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect((await db.select().from(schema.apiKeys)).length).toBe(0);
    expect((await db.select().from(outbox)).map((row) => row.type)).toEqual([
      'temari.auth.otp_requested.v1',
    ]);
  });

  it('rate limits by socket address when x-forwarded-for is absent', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-03-02T10:00:05Z'));
    const send = (remoteAddress: string) =>
      app.request(
        '/v1/commands/auth.otp_request',
        { method: 'POST', headers: json, body: JSON.stringify({ email: EMAIL }) },
        { incoming: { socket: { remoteAddress } } },
      );

    for (let i = 0; i < 10; i += 1) {
      expect((await send('198.51.100.20')).status).toBe(200);
    }
    const limited = await send('198.51.100.20');
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: 'rate_limited' });

    const other = await send('198.51.100.21');
    expect(other.status).toBe(200);
  });

  it('rate limits by the last x-forwarded-for entry when the proxy is trusted', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-03-02T10:00:05Z'));
    const trustedApp = createApp({ db, trustProxy: true });
    const send = (forwarded: string, remoteAddress = '203.0.113.9') =>
      trustedApp.request(
        '/v1/commands/auth.otp_request',
        {
          method: 'POST',
          headers: { ...json, 'x-forwarded-for': forwarded },
          body: JSON.stringify({ email: EMAIL }),
        },
        { incoming: { socket: { remoteAddress } } },
      );

    for (let i = 0; i < 10; i += 1) {
      expect((await send(`198.51.100.${i}, 203.0.113.30`)).status).toBe(200);
    }
    const limited = await send('198.51.100.99, 203.0.113.30', '203.0.113.10');
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: 'rate_limited' });

    const otherForwarded = await send('203.0.113.30, 203.0.113.31');
    expect(otherForwarded.status).toBe(200);
  });

  it('rate limits trusted requests by socket address when x-forwarded-for is absent', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-03-02T10:00:05Z'));
    const trustedApp = createApp({ db, trustProxy: true });
    const send = (remoteAddress: string) =>
      trustedApp.request(
        '/v1/commands/auth.otp_request',
        { method: 'POST', headers: json, body: JSON.stringify({ email: EMAIL }) },
        { incoming: { socket: { remoteAddress } } },
      );

    for (let i = 0; i < 10; i += 1) {
      expect((await send('198.51.100.40')).status).toBe(200);
    }
    const limited = await send('198.51.100.40');
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: 'rate_limited' });

    expect((await send('198.51.100.41')).status).toBe(200);
  });

  it('rate limits by socket address regardless of x-forwarded-for when the proxy is not trusted', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-03-02T10:00:05Z'));
    const send = (forwarded: string, remoteAddress = '203.0.113.20') =>
      app.request(
        '/v1/commands/auth.otp_request',
        {
          method: 'POST',
          headers: { ...json, 'x-forwarded-for': forwarded },
          body: JSON.stringify({ email: EMAIL }),
        },
        { incoming: { socket: { remoteAddress } } },
      );

    for (let i = 0; i < 10; i += 1) {
      expect((await send(`198.51.100.${i}`)).status).toBe(200);
    }
    const limited = await send('203.0.113.30');
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: 'rate_limited' });

    expect((await send('198.51.100.99', '203.0.113.21')).status).toBe(200);
  });

  it('returns 404 for the removed account.create route', async () => {
    const res = await app.request('/v1/commands/account.create', {
      method: 'POST',
      headers: { ...json, Authorization: 'Bearer tmr_anything' },
      body: JSON.stringify(account),
    });

    expect(res.status).toBe(404);
  });

  it('returns 400 with issues for an invalid body', async () => {
    const res = await otpRequest('not-an-email');
    const body = (await res.json()) as { error?: string; issues?: unknown[] };

    expect(res.status).toBe(400);
    expect(body.error).toBe('invalid_input');
    expect(body.issues?.length).toBeGreaterThan(0);
  });

  it('returns a specific reason for an invalid webhook event type', async () => {
    vi.stubEnv('SECRETS_KEY', `${'a'.repeat(43)}=`);
    const key = (await signup()).api_key;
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

  it('returns a specific reason for a blocked webhook URL', async () => {
    vi.stubEnv('SECRETS_KEY', `${'a'.repeat(43)}=`);
    const key = (await signup()).api_key;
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
    vi.stubEnv('SECRETS_KEY', `${'a'.repeat(43)}=`);
    const key = (await signup()).api_key;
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
    vi.stubEnv('SECRETS_KEY', `${'a'.repeat(43)}=`);
    const { api_key: key, user_id: userId } = await signup();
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
        user_id: userId,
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
    vi.stubEnv('SECRETS_KEY', `${'a'.repeat(43)}=`);
    const key = (await signup()).api_key;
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
    vi.stubEnv('SECRETS_KEY', `${'a'.repeat(43)}=`);
    const key = (await signup()).api_key;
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

  it('returns 400 with a fixed issue for malformed or empty JSON bodies', async () => {
    for (const body of ['{"email":', '']) {
      const res = await app.request('/v1/commands/auth.otp_request', {
        method: 'POST',
        headers: json,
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
    const res = await app.request('/v1/commands/auth.otp_request', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ email: EMAIL }),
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
      }
    }
    expect(doc.paths?.['/v1/commands/apikey.issue']?.post?.security).toEqual([{ bearerAuth: [] }]);
    expect(doc.paths?.['/v1/commands/auth.otp_request']?.post?.security).toBeUndefined();
    expect(doc.paths?.['/v1/commands/auth.otp_request']?.post?.responses).toHaveProperty('429');
    expect(doc.paths?.['/v1/commands/auth.otp_verify']?.post?.responses).toHaveProperty('422');
    expect(doc.paths?.['/v1/commands/apikey.issue']?.post?.responses).toHaveProperty('401');
    expect(doc.paths).not.toHaveProperty('/v1/commands/waitlist.approve');
  });

  describe('error descriptions in OpenAPI', () => {
    type OpenApi = {
      paths: Record<string, {
        post: { responses: Record<string, { description?: string }> };
      }>;
    };

    it('gives each command route its own error response descriptions', async () => {
      const doc = (await (await app.request('/openapi.json')).json()) as OpenApi;

      expect(doc.paths['/v1/commands/auth.otp_verify']?.post.responses['422']?.description)
        .toBe('Account required');
      expect(doc.paths['/v1/commands/auth.otp_verify']?.post.responses['409']?.description)
        .toBe('Account choice required');
      expect(doc.paths['/v1/commands/webhook.create']?.post.responses['422'])
        .toBeUndefined();
    });
  });

  it('reports a database failure on /health without leaking details', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const failingApp = createApp({
      db: stubDb({
        execute: async () => {
          throw new Error('secret-db-detail');
        },
      }),
    });

    const res = await failingApp.request('/health');
    const text = await res.text();
    expect(res.status).toBe(503);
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
    });

    const res = await failingApp.request('/v1/commands/auth.otp_request', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ email: EMAIL }),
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
      { code: 'invalid_code', status: 400, error: 'invalid_code' },
      { code: 'account_required', status: 422, error: 'account_required' },
      { code: 'account_choice_required', status: 409, error: 'account_choice_required' },
      { code: 'idempotency_conflict', status: 409, error: 'idempotency_conflict' },
    ] as const;

    for (const c of cases) {
      const failingApp = createApp({
        db: stubDb({
          transaction: async () => {
            throw new CommandError(c.code, 'secret-command-message', [
              { path: ['email'], message: 'bad' },
            ]);
          },
        }),
      });

      const res = await failingApp.request('/v1/commands/auth.otp_request', {
        method: 'POST',
        headers: json,
        body: JSON.stringify({ email: EMAIL }),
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
