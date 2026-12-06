import { authOtpRequestedV1 } from '@temari/contracts';
import { executeCommand, type Db } from '@temari/core';
import { decryptSecret, schema } from '@temari/core/testing';
import { createTestDb } from '@temari/core/testing';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app.ts';
import { drainOnce } from '../../worker/src/drain.ts';
import { createMappers } from '../../worker/src/mappers.ts';
import { createSubscribers } from '../../worker/src/subscribers.ts';

type Raw = {
  lead_id: string;
  google_key: string;
  user_column_data: unknown[];
  [key: string]: unknown;
};

const EMAIL = 'broker@temari.local';
const SECRETS_KEY = `${'a'.repeat(43)}=`;
const json = { 'Content-Type': 'application/json' };
const account = { name: 'Test broker', country: 'MX', timezone: 'America/Mexico_City' };
const systemCtx = { accountId: null, actor: { type: 'system', id: 'test_runner' }, correlationId: 'setup' } as const;

function fixture(name: string): Raw {
  return JSON.parse(
    readFileSync(
      new URL(`../../../packages/adapters/src/google-ads/fixtures/${name}`, import.meta.url),
      'utf8',
    ),
  ) as Raw;
}

describe('google ads inbound webhook', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: ReturnType<typeof createApp>;
  let connection: { connection_id: string; secret: string };
  let apiKey: string;

  beforeEach(async () => {
    db = await createTestDb();
    app = createApp({ db, googleAds: { secretsKey: SECRETS_KEY } });

    await executeCommand(db, 'waitlist.join', { email: EMAIL }, systemCtx);
    expect((await app.request('/v1/commands/auth.otp_request', {
      method: 'POST', headers: json, body: JSON.stringify({ email: EMAIL }),
    })).status).toBe(200);
    const [otp] = await db.select().from(schema.outbox);
    const code = authOtpRequestedV1.data.parse(otp?.envelope.data).code;
    const verified = await app.request('/v1/commands/auth.otp_verify', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ email: EMAIL, code, account }),
    });
    const { api_key } = (await verified.json()) as { api_key: string };
    apiKey = api_key;

    const created = await app.request('/v1/commands/connection.create', {
      method: 'POST',
      headers: { ...json, Authorization: `Bearer ${api_key}` },
      body: JSON.stringify({ source: 'google_ads', name: ' lead form ' }),
    });
    expect(created.status).toBe(200);
    connection = (await created.json()) as { connection_id: string; secret: string };
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function post(
    body: Record<string, unknown>,
    connectionId: string = connection.connection_id,
    headers: Record<string, string> = {},
  ) {
    return app.request(`/v1/inbound/google_ads/${connectionId}`, {
      method: 'POST',
      headers: { ...json, ...headers },
      body: JSON.stringify(body),
    });
  }

  function withSecret(name: string, secret: string = connection.secret) {
    return { ...fixture(name), google_key: secret };
  }

  function subscribers() {
    return createSubscribers({
      db: db as Db,
      mailer: { send: vi.fn(async () => undefined) },
      mappers: createMappers(),
    });
  }

  it('accepts a valid webhook once per lead and never stores the key', async () => {
    const raw = fixture('lead.json');
    const first = await post(withSecret('lead.json'), connection.connection_id, {
      'x-request-id': 'req_google',
    });

    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({});
    const [record] = await db.select().from(schema.inboundRecords);
    expect(record).toMatchObject({
      accountId: expect.any(String),
      source: 'google_ads',
      dedupKey: raw.lead_id,
      status: 'received',
    });
    expect(record?.payload).not.toHaveProperty('google_key');
    expect(JSON.stringify(record?.payload)).not.toContain(connection.secret);

    const [received] = (await db.select().from(schema.outbox))
      .filter((row) => row.type === 'temari.inbound.received.v1');
    expect(received?.envelope.temaricorrelation).toBe('req_google');
    expect(received?.envelope.temariactor).toEqual({
      type: 'integration', id: connection.connection_id,
    });

    const retry = await post(withSecret('lead.json'));
    expect(retry.status).toBe(200);
    expect(await db.select().from(schema.inboundRecords)).toHaveLength(1);
  });

  it('rejects a wrong key, an unknown connection and another source with the same body', async () => {
    const wrongKey = await post(withSecret('lead.json', 'wrong-secret'));
    const unknownConnection = await post(
      withSecret('lead.json'),
      '018f0000-0000-7000-8000-000000000099',
    );
    const other = await app.request('/v1/commands/connection.create', {
      method: 'POST',
      headers: { ...json, Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ source: 'api', name: 'api connection' }),
    });
    const otherConnection = (await other.json()) as { connection_id: string; secret: string };
    const otherSource = await post(
      withSecret('lead.json', otherConnection.secret),
      otherConnection.connection_id,
    );

    expect(wrongKey.status).toBe(403);
    expect(await wrongKey.json()).toEqual({ error: 'forbidden' });
    expect(unknownConnection.status).toBe(403);
    expect(await unknownConnection.json()).toEqual({ error: 'forbidden' });
    expect(otherSource.status).toBe(403);
    expect(await otherSource.json()).toEqual({ error: 'forbidden' });
    expect(await db.select().from(schema.inboundRecords)).toEqual([]);
  });

  it('quarantines an invalid body and rejects non-JSON and oversized bodies', async () => {
    const invalid = await post({ google_key: connection.secret, user_column_data: [] });
    const nonJson = await app.request(`/v1/inbound/google_ads/${connection.connection_id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify(withSecret('lead.json')),
    });
    const oversized = JSON.stringify({ ...withSecret('lead.json'), padding: 'x'.repeat(257 * 1024) });
    const tooBig = await app.request(`/v1/inbound/google_ads/${connection.connection_id}`, {
      method: 'POST',
      headers: { ...json, 'Content-Length': String(oversized.length) },
      body: oversized,
    });

    expect(invalid.status).toBe(500);
    expect(nonJson.status).toBe(415);
    expect(tooBig.status).toBe(413);
    expect(await db.select().from(schema.inboundRecords)).toEqual([]);
    expect(await db.select().from(schema.inboundQuarantine)).toHaveLength(1);
  });

  it('quarantines an unparseable body for a known connection only', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const body = JSON.stringify({ google_key: connection.secret, user_column_data: [] });
    const url = `/v1/inbound/google_ads/${connection.connection_id}`;
    const known = await app.request(url, { method: 'POST', headers: json, body });

    expect(known.status).toBe(500);
    expect(await known.json()).toEqual({ error: 'parse_failed' });
    const rows = await db.select().from(schema.inboundQuarantine);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      source: 'google_ads',
      connectionHint: connection.connection_id,
      bodyHash: createHash('sha256').update(body).digest('hex'),
      attempts: 1,
      reason: 'parse_failed',
    });
    expect(rows[0]?.bodyCiphertext).not.toContain(body);
    expect(decryptSecret(rows[0]!.bodyCiphertext, SECRETS_KEY)).toBe(
      Buffer.from(body).toString('base64url'),
    );

    const retry = await app.request(url, { method: 'POST', headers: json, body });
    expect(retry.status).toBe(500);

    const unknown = await app.request(
      '/v1/inbound/google_ads/018f0000-0000-7000-8000-000000000099',
      { method: 'POST', headers: json, body },
    );
    const wrongType = await app.request(url, {
      method: 'POST', headers: { 'Content-Type': 'text/plain' }, body,
    });

    expect(unknown.status).toBe(400);
    expect(wrongType.status).toBe(415);
    const retried = await db.select().from(schema.inboundQuarantine);
    expect(retried).toHaveLength(1);
    expect(retried[0]?.attempts).toBe(2);
    expect(await db.select().from(schema.inboundRecords)).toEqual([]);
    expect(log.mock.calls.flat().join(' ')).not.toContain(body);
  });

  it('rejects malformed bodies that cannot be authenticated without quarantining them', async () => {
    const url = `/v1/inbound/google_ads/${connection.connection_id}`;
    const noKey = await app.request(url, {
      method: 'POST', headers: json, body: JSON.stringify({ padding: 'one' }),
    });
    const wrongKey = await post({ google_key: 'wrong-secret', user_column_data: [] });
    const unparseable = await app.request(url, {
      method: 'POST', headers: json,
      body: `{"lead_id":"x","google_key":"${connection.secret}",`,
    });

    expect(noKey.status).toBe(403);
    expect(wrongKey.status).toBe(403);
    expect(unparseable.status).toBe(400);
    expect(await db.select().from(schema.inboundQuarantine)).toEqual([]);
    expect(await db.select().from(schema.inboundRecords)).toEqual([]);
  });

  it('answers 500 and logs once without storing when no quarantine key is configured', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const unconfigured = createApp({ db });
    const body = JSON.stringify({ google_key: connection.secret, user_column_data: [] });

    const response = await unconfigured.request(
      `/v1/inbound/google_ads/${connection.connection_id}`,
      { method: 'POST', headers: json, body },
    );

    expect(response.status).toBe(500);
    expect(log).toHaveBeenCalledWith(
      JSON.stringify({ event: 'quarantine_unconfigured', source: 'google_ads' }),
    );
    expect(await db.select().from(schema.inboundQuarantine)).toEqual([]);
  });

  it('drains the received event through transform and load into a lead', async () => {
    expect((await post(withSecret('lead.json'))).status).toBe(200);

    expect(await drainOnce(db, subscribers(), 100)).toBeGreaterThan(0);
    expect(await drainOnce(db, subscribers(), 100)).toBeGreaterThan(0);

    const [record] = await db.select().from(schema.inboundRecords);
    expect(record).toMatchObject({ status: 'loaded', leadId: expect.any(String) });
    const leads = await db.select().from(schema.leads);
    expect(leads).toHaveLength(1);
    expect(leads[0]?.name).toBe('Ana López');
    const events = await db.select().from(schema.outbox);
    expect(events.map((row) => row.type)).toContain('temari.lead.ingested.v1');
    expect(events.filter((row) => row.type === 'temari.inbound.received.v1')
      .every((row) => row.status === 'done')).toBe(true);
  });

  it('blocks the no-contact fixture when the worker maps it', async () => {
    expect((await post(withSecret('lead-no-contact.json'))).status).toBe(200);

    expect(await drainOnce(db, subscribers(), 100)).toBeGreaterThan(0);

    const [record] = await db.select().from(schema.inboundRecords);
    expect(record).toMatchObject({ status: 'blocked', blockedPhase: 'transform', reason: 'no phone or email' });
    expect(await db.select().from(schema.leads)).toEqual([]);
    const events = await db.select().from(schema.outbox);
    expect(events.map((row) => row.type)).toContain('temari.inbound.blocked.v1');
  });
});
