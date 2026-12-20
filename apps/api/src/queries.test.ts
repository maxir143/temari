import { authOtpRequestedV1, queries } from '@temari/contracts';
import { executeCommand, type Db } from '@temari/core';
import { outbox, schema } from '@temari/core/testing';;
import { createTestDb } from '@temari/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app.ts';

const json = { 'Content-Type': 'application/json' };
const account = { name: 'Test broker', country: 'MX', timezone: 'America/Mexico_City' };
const email = 'ines.sevillanieto38@corpfolder.com';
const systemCtx = { accountId: null, actor: { type: 'system', id: 'test_runner' }, correlationId: 'setup' } as const;

type Signup = { api_key: string; account_id: string };
type Issue = { api_key_id: string; api_key: string };
type Lead = { lead_id: string };

describe('query routes', () => {
  let db: Db;
  let app: ReturnType<typeof createApp>;
  let key: string;
  let leadId: string;

  beforeEach(async () => {
    db = await createTestDb();
    app = createApp({ db });

    await executeCommand(db, 'waitlist.join', { email }, systemCtx);
    expect((await app.request('/v1/commands/auth.otp_request', {
      method: 'POST', headers: json, body: JSON.stringify({ email }),
    })).status).toBe(200);
    const events = await db.select().from(outbox);
    const event = events.find((row) => row.type === 'temari.auth.otp_requested.v1');
    const code = authOtpRequestedV1.data.parse(event?.envelope.data).code;
    const verified = await app.request('/v1/commands/auth.otp_verify', {
      method: 'POST', headers: json, body: JSON.stringify({ email, code, account }),
    });
    expect(verified.status).toBe(200);
    key = ((await verified.json()) as Signup).api_key;

    const ingested = await app.request('/v1/commands/lead.ingest', {
      method: 'POST',
      headers: { ...json, Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        name: 'Yolanda',
        contacts: [{ kind: 'phone', value: '+525512345678' }],
        source: 'api',
        }),
    });
    expect(ingested.status).toBe(200);
    leadId = ((await ingested.json()) as Lead).lead_id;
  });

  const post = (path: string, body: Record<string, unknown>, apiKey?: string) =>
    app.request(path, {
      method: 'POST',
      headers: apiKey ? { ...json, Authorization: `Bearer ${apiKey}` } : json,
      body: JSON.stringify(body),
    });

  const signup = async (signupEmail: string, name: string): Promise<string> => {
    await executeCommand(db, 'waitlist.join', { email: signupEmail }, systemCtx);
    expect((await post('/v1/commands/auth.otp_request', { email: signupEmail })).status).toBe(200);
    const events = await db.select().from(outbox);
    const event = events.filter((row) => row.type === 'temari.auth.otp_requested.v1').at(-1);
    const code = authOtpRequestedV1.data.parse(event?.envelope.data).code;
    const verified = await post('/v1/commands/auth.otp_verify', {
      email: signupEmail,
      code,
      account: { name, country: 'MX', timezone: 'America/Mexico_City' },
    });
    expect(verified.status).toBe(200);
    return (await verified.json() as Signup).api_key;
  };

  it('requires a bearer key on every generated query route', async () => {
    for (const name of Object.keys(queries)) {
      const bodies: Record<string, unknown> = {
        'lead.get': { lead_id: leadId },
        'lead.messages': { lead_id: leadId },
        'secret.get': { secret_id: leadId },
        'property.get': { property_id: leadId },
        'property.brief': { property_id: leadId },
        'property.search': {},
        'project.get': { project_id: leadId },
        'vocabulary.get': { locale: 'es-MX' },
        'vocabulary.search': { text: 'baño' },
        'knowledge.search': { text: 'baño' },
        'csv_file.get': { file_id: leadId },
        'metadata.get': { entity: 'lead', id: leadId },
        'usage.summary': { from: '2026-12-01', to: '2026-12-02' },
      };
      const body = { ...(bodies[name] as Record<string, unknown> | undefined) };
      const res = await post(`/v1/queries/${name}`, body);
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: 'unauthorized' });
    }
  });

  it('serves all four queries with a key', async () => {
    const me = await post('/v1/queries/account.me', {}, key);
    expect(me.status).toBe(200);
    const meBody = await me.json() as Record<string, unknown>;
    expect(meBody).toMatchObject({
      account: { name: 'Test broker', country: 'MX' },
      user: { email },
      role: 'owner',
    });
    expect(Object.keys(meBody).sort()).toEqual(['account', 'role', 'scopes', 'user']);
    expect(JSON.stringify(meBody)).not.toContain('tmr_');

    const list = await post('/v1/queries/lead.list', { limit: 10 }, key);
    expect(list.status).toBe(200);
    expect(await list.json()).toMatchObject({
      items: [{ id: leadId, name: 'Yolanda', primary_phone: '+525512345678' }],
      next_cursor: null,
    });

    const detail = await post('/v1/queries/lead.get', { lead_id: leadId }, key);
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({ id: leadId, name: 'Yolanda' });

    const thread = await post('/v1/queries/lead.messages', { lead_id: leadId }, key);
    expect(thread.status).toBe(200);
    expect(await thread.json()).toEqual({
      conversations: [],
      messages: [],
      next_cursor: null,
    });
  });

  it('serves property queries in the canonical shape', async () => {
    const upserted = await post('/v1/commands/property.upsert', {
      ref_source: 'csv',
      ref_id: 'CSV-1',
      kind: 'unit',
      subtype: 'apartment',
      use: 'residential',
      name: 'Depa Roma',
      active: true,
      location: { latitude: 19.42, longitude: -99.16, address: 'Av. Reforma 120' },
      financials: { operations: [{ type: 'sale', price: 8950000, currency: 'MXN' }] },
      specs: [{ key: 'bedrooms', scope: 'unit', value: 2 }],
    }, key);
    expect(upserted.status).toBe(200);
    const propertyId = ((await upserted.json()) as { property_id: string }).property_id;

    const detail = await post('/v1/queries/property.get', { property_id: propertyId }, key);
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({
      id: propertyId,
      kind: 'unit',
      subtype: 'apartment',
      location: { latitude: 19.42, longitude: -99.16, address: 'Av. Reforma 120' },
      financials: { operations: [{ type: 'sale', price: 8950000, currency: 'MXN' }] },
      specs: [{ key: 'bedrooms', scope: 'unit', value: 2 }],
    });

    const list = await post('/v1/queries/property.list', { limit: 10 }, key);
    expect(list.status).toBe(200);
    expect(await list.json()).toMatchObject({ items: [{ id: propertyId, name: 'Depa Roma' }] });
  });

  it('maps not_found to 404 and invalid input to 400', async () => {
    const missing = await post('/v1/queries/lead.get', {
      lead_id: '018f0000-0000-7000-8000-000000000099',
    }, key);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: 'not_found' });

    const invalid = await post('/v1/queries/lead.list', { limit: 101 }, key);
    expect(invalid.status).toBe(400);
    expect((await invalid.json() as { error?: string }).error).toBe('invalid_input');
  });

  it('answers 400 (never 500) for tampered cursors and out-of-range limits', async () => {
    const badCursors = [
      '!!!not-base64!!!',
      Buffer.from('not json', 'utf8').toString('base64url'),
      Buffer.from(JSON.stringify({ updated_at: 'nope', id: 'nope' }), 'utf8')
        .toString('base64url'),
    ];
    for (const cursor of badCursors) {
      const res = await post('/v1/queries/lead.list', { cursor }, key);
      expect(res.status).toBe(400);
      expect((await res.json() as { error?: string }).error).toBe('invalid_input');
    }

    const messages = await post('/v1/queries/lead.messages', {
      lead_id: leadId,
      cursor: '%%%',
    }, key);
    expect(messages.status).toBe(400);

    for (const limit of [0, 101, 1.5]) {
      const res = await post('/v1/queries/lead.list', { limit }, key);
      expect(res.status).toBe(400);
      expect((await res.json() as { error?: string }).error).toBe('invalid_input');
    }
  });

  it('returns 404 for another account lead and hides it from list and messages', async () => {
    const otherKey = await signup('claudio.santana16@corpfolder.com', 'Other broker');
    const ingested = await post('/v1/commands/lead.ingest', {
      name: 'B-SECRET-LEAD',
      contacts: [{ kind: 'email', value: 'b.secret@example.com' }],
      source: 'api',
    }, otherKey);
    expect(ingested.status).toBe(200);
    const otherLeadId = (await ingested.json() as Lead).lead_id;

    const detail = await post('/v1/queries/lead.get', { lead_id: otherLeadId }, key);
    expect(detail.status).toBe(404);
    expect(await detail.json()).toEqual({ error: 'not_found' });

    const list = await post('/v1/queries/lead.list', { q: 'B-SECRET-LEAD' }, key);
    expect(list.status).toBe(200);
    expect((await list.json() as { items: unknown[] }).items).toEqual([]);

    const thread = await post('/v1/queries/lead.messages', { lead_id: otherLeadId }, key);
    expect(thread.status).toBe(200);
    expect(await thread.json()).toEqual({
      conversations: [],
      messages: [],
      next_cursor: null,
    });
  });

  it('rejects a key without leads:read with 403', async () => {
    const issued = await post('/v1/commands/apikey.issue', { name: 'write-only', scopes: ['leads:write'] }, key);
    expect(issued.status).toBe(200);
    const limited = ((await issued.json()) as Issue).api_key;

    const res = await post('/v1/queries/lead.list', {}, limited);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'forbidden' });
  });

  it('answers 403 on webhook.list for an agent-role key', async () => {
    const issued = await post('/v1/commands/apikey.issue', { name: 'agent', scopes: ['leads:read'] }, key);
    expect(issued.status).toBe(200);
    const agentKey = ((await issued.json()) as Issue).api_key;
    await db.update(schema.memberships).set({ role: 'agent' });

    const leadList = await post('/v1/queries/lead.list', {}, agentKey);
    expect(leadList.status).toBe(200);
    const webhooks = await post('/v1/queries/webhook.list', {}, agentKey);
    expect(webhooks.status).toBe(403);
    expect(await webhooks.json()).toEqual({ error: 'forbidden' });
  });

  it('publishes every query in OpenAPI with the standard error responses', async () => {
    const res = await app.request('/openapi.json');
    const spec = await res.json() as {
      paths: Record<string, Record<string, {
        security?: unknown[];
        responses: Record<string, unknown>;
      }>>;
    };

    for (const name of Object.keys(queries)) {
      const route = spec.paths[`/v1/queries/${name}`]?.post;
      expect(route).toBeDefined();
      expect(route?.security).toBeDefined();
      for (const status of ['200', '400', '401', '403', '500']) {
        expect(route?.responses[status]).toBeDefined();
      }
    }
    expect(spec.paths['/v1/queries/lead.get']?.post?.responses['404']).toBeDefined();
  });
});
