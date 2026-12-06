import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { executeCommand } from '@temari/core';
import { decryptSecret, encryptSecret, schema } from '@temari/core/testing';
import { createTestDb } from '@temari/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app.ts';

const APP_SECRET = 'meta-app-secret-test';
const VERIFY_TOKEN = 'verify-me';
const ACCOUNT_ID = '018f0000-0000-7000-8000-00000000000a';
const SECRETS_KEY = `${'a'.repeat(43)}=`; // 32 bytes, base64

const raw = readFileSync(
  new URL('../../../packages/adapters/src/meta-lead-ads/fixtures/webhook.json', import.meta.url),
  'utf8',
);
const webhook = JSON.parse(raw) as { entry: { changes: { value: { leadgen_id: string; page_id: string } }[] }[] };

function signature(body: string, secret: string = APP_SECRET): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

describe('meta lead ads inbound', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: ReturnType<typeof createApp>;

  beforeEach(async () => {
    db = await createTestDb();
    app = createApp({
      db,
      meta: { appSecret: APP_SECRET, verifyToken: VERIFY_TOKEN, secretsKey: SECRETS_KEY },
    });
    await db.insert(schema.accounts).values({
      id: ACCOUNT_ID,
      name: 'Test broker',
      country: 'MX',
      timezone: 'America/Mexico_City',
    });
    await executeCommand(db, 'connection.link_meta_page', {
      page_id: 'page-123',
      page_name: 'Test page',
      credentials: encryptSecret('page-token', SECRETS_KEY),
    }, {
      accountId: ACCOUNT_ID,
      actor: { type: 'integration', id: 'oauth' },
      correlationId: 'cmd_test',
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function post(body: string = raw, headers: Record<string, string> = {}) {
    return app.request('/v1/inbound/meta_lead_ads', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Hub-Signature-256': signature(body),
        ...headers,
      },
      body,
    });
  }

  it('answers the verify challenge only with the right token', async () => {
    const ok = await app.request(
      '/v1/inbound/meta_lead_ads?hub.mode=subscribe'
      + `&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=challenge-123`,
    );
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe('challenge-123');

    const bad = await app.request(
      '/v1/inbound/meta_lead_ads?hub.mode=subscribe'
      + '&hub.verify_token=wrong&hub.challenge=challenge-123',
    );
    expect(bad.status).toBe(403);
  });

  it('matches a URL-encoded verify token with URL-reserved characters', async () => {
    const token = 'page+token/with=chars';
    const special = createApp({
      db,
      meta: { appSecret: APP_SECRET, verifyToken: token, secretsKey: SECRETS_KEY },
    });

    const ok = await special.request(
      '/v1/inbound/meta_lead_ads?hub.mode=subscribe'
      + `&hub.verify_token=${encodeURIComponent(token)}&hub.challenge=ok-123`,
    );
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe('ok-123');

    const bad = await special.request(
      '/v1/inbound/meta_lead_ads?hub.mode=subscribe'
      + `&hub.verify_token=${encodeURIComponent(`${token}x`)}&hub.challenge=ok-123`,
    );
    expect(bad.status).toBe(403);
  });

  it('accepts a signed webhook for a linked page once per leadgen id', async () => {
    const first = await post(raw, { 'x-request-id': 'req_meta' });

    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({});
    const records = await db.select().from(schema.inboundRecords);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      accountId: ACCOUNT_ID,
      source: 'meta_lead_ads',
      dedupKey: webhook.entry[0]?.changes[0]?.value.leadgen_id,
      status: 'received',
      payload: webhook.entry[0]?.changes[0]?.value,
    });
    const [received] = (await db.select().from(schema.outbox))
      .filter((row) => row.type === 'temari.inbound.received.v1');
    expect(received?.envelope.temaricorrelation).toBe('req_meta');
    expect(received?.envelope.temariactor.type).toBe('integration');

    const replay = await post();
    expect(replay.status).toBe(200);
    expect(await db.select().from(schema.inboundRecords)).toHaveLength(1);
  });

  it('quarantines an unparseable signed body and dedupes retries', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const body = '{not json';
    const first = await post(body);

    expect(first.status).toBe(500);
    expect(await first.json()).toEqual({ error: 'parse_failed' });
    const rows = await db.select().from(schema.inboundQuarantine);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      source: 'meta_lead_ads',
      connectionHint: null,
      bodyHash: createHash('sha256').update(body).digest('hex'),
      attempts: 1,
      reason: 'parse_failed',
    });
    expect(rows[0]?.bodyCiphertext).not.toContain(body);
    expect(decryptSecret(rows[0]!.bodyCiphertext, SECRETS_KEY)).toBe(
      Buffer.from(body).toString('base64url'),
    );

    const retry = await post(body);
    expect(retry.status).toBe(500);
    const retried = await db.select().from(schema.inboundQuarantine);
    expect(retried).toHaveLength(1);
    expect(retried[0]?.attempts).toBe(2);
    expect(await db.select().from(schema.inboundRecords)).toEqual([]);
    expect(log.mock.calls.flat().join(' ')).not.toContain(body);
  });

  it('quarantines signed JSON that fails the webhook parser', async () => {
    const response = await post(JSON.stringify({ unexpected: true }));

    expect(response.status).toBe(500);
    expect(await db.select().from(schema.inboundQuarantine)).toHaveLength(1);
  });

  it('returns 200 with no record for an unknown page and logs only a count', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const unknown = JSON.parse(raw) as typeof webhook;
    unknown.entry[0]!.changes[0]!.value.page_id = 'other-page';
    const body = JSON.stringify(unknown);

    const response = await post(body);

    expect(response.status).toBe(200);
    expect(await db.select().from(schema.inboundRecords)).toEqual([]);
    expect(log).toHaveBeenCalledWith(JSON.stringify({ event: 'meta_unrouted', count: 1 }));
  });

  it('rejects a bad signature without storing anything', async () => {
    const response = await post(raw, { 'X-Hub-Signature-256': signature(raw, 'wrong') });

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'forbidden' });
    expect(await db.select().from(schema.inboundRecords)).toEqual([]);
    expect(await db.select().from(schema.inboundQuarantine)).toEqual([]);
  });

  it('rejects missing and malformed signature headers with 403, not 500', async () => {
    const missing = await app.request('/v1/inbound/meta_lead_ads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: raw,
    });
    const malformed = await post(raw, { 'X-Hub-Signature-256': 'sha256=deadbeef' });

    expect(missing.status).toBe(403);
    expect(await missing.json()).toEqual({ error: 'forbidden' });
    expect(malformed.status).toBe(403);
    expect(await malformed.json()).toEqual({ error: 'forbidden' });
    expect(await db.select().from(schema.inboundRecords)).toEqual([]);
  });

  it('signs the exact raw bytes, not a re-serialized body', async () => {
    const response = await app.request('/v1/inbound/meta_lead_ads', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Hub-Signature-256': signature(raw),
      },
      body: `${raw}\n`,
    });

    expect(response.status).toBe(403);
    expect(await db.select().from(schema.inboundRecords)).toEqual([]);
  });

  it('answers 500 and logs once without storing when no quarantine key is configured', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const unconfigured = createApp({
      db,
      meta: { appSecret: APP_SECRET, verifyToken: VERIFY_TOKEN },
    });
    const body = '{not json';

    const response = await unconfigured.request('/v1/inbound/meta_lead_ads', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Hub-Signature-256': signature(body),
      },
      body,
    });

    expect(response.status).toBe(500);
    expect(log).toHaveBeenCalledWith(
      JSON.stringify({ event: 'quarantine_unconfigured', source: 'meta_lead_ads' }),
    );
    expect(await db.select().from(schema.inboundQuarantine)).toEqual([]);
  });

  it('answers 503 when Meta env is missing', async () => {
    const unconfigured = createApp({ db, meta: {} });

    const handshake = await unconfigured.request('/v1/inbound/meta_lead_ads');
    const webhookPost = await unconfigured.request('/v1/inbound/meta_lead_ads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: raw,
    });

    expect(handshake.status).toBe(503);
    expect(await handshake.json()).toEqual({ error: 'meta_not_configured' });
    expect(webhookPost.status).toBe(503);
    expect(await webhookPost.json()).toEqual({ error: 'meta_not_configured' });
  });
});
