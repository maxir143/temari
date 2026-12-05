import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { executeCommand } from '@temari/core';
import { encryptSecret, schema } from '@temari/core/testing';;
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
    app = createApp({ db, meta: { appSecret: APP_SECRET, verifyToken: VERIFY_TOKEN } });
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
    const special = createApp({ db, meta: { appSecret: APP_SECRET, verifyToken: token } });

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
