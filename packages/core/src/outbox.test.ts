import { EventEnvelope } from '@temari/contracts';
import { readFileSync } from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from './db/client.ts';
import { accounts, outbox } from './db/schema.ts';
import { claimBatch, markDone, markFailed } from './outbox.ts';
import { createTestDb } from './testing.ts';

const accountId = '018f0000-0000-7000-8000-000000000000';
const eventId = '018f0000-0000-7000-8000-000000000001';
const envelope = EventEnvelope.parse({
  specversion: '1.0',
  id: eventId,
  type: 'temari.account.created.v1',
  source: `temari/accounts/${accountId}`,
  subject: `account/${accountId}`,
  time: '2026-12-03T18:00:00Z',
  data: { account_id: accountId, name: 'Test', country: 'MX' },
  temariactor: { type: 'system', id: 'test_runner' },
  temaricorrelation: 'cmd_test_correlation',
});

async function insertEvent(db: Db) {
  await db.insert(accounts).values({
    id: accountId,
    name: 'Test',
    country: 'MX',
    timezone: 'America/Mexico_City',
  });
  await db.insert(outbox).values({
    id: eventId,
    accountId,
    type: envelope.type,
    subject: envelope.subject,
    envelope,
  });
}

async function eventRow(db: Db) {
  const [row] = await db.select().from(outbox).where(eq(outbox.id, eventId));
  return row;
}

describe('outbox', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
    await insertEvent(db);
  });

  it('claims a queued row once', async () => {
    const claimed = await claimBatch(db, 10);
    expect(claimed).toHaveLength(1);
    expect(claimed[0]).toMatchObject({ id: eventId, status: 'processing', attempts: 1 });
    expect(await claimBatch(db, 10)).toEqual([]);
  });

  it('returns the full row when the driver exposes raw results as an array', async () => {
    const execute = db.execute.bind(db);
    db.execute = (async (...args: Parameters<Db['execute']>) => {
      const result = (await execute(...args)) as unknown as { rows: unknown[] };
      return result.rows;
    }) as Db['execute'];

    const claimed = await claimBatch(db, 10);
    expect(claimed).toHaveLength(1);
    expect(claimed[0]).toMatchObject({ id: eventId, status: 'processing', attempts: 1, envelope });
  });

  it('reclaims a stale processing row', async () => {
    await db
      .update(outbox)
      .set({ status: 'processing', lockedAt: new Date(Date.now() - 10 * 60_000), attempts: 1 })
      .where(eq(outbox.id, eventId));
    const claimed = await claimBatch(db, 10);
    expect(claimed).toHaveLength(1);
    expect(claimed[0]).toMatchObject({ id: eventId, status: 'processing', attempts: 2 });
  });

  it('requeues a failed row in the future and keeps the error', async () => {
    const [claimed] = await claimBatch(db, 10);
    await markFailed(db, eventId, 'delivery exploded', claimed!.lockedAt!);

    const row = await eventRow(db);
    expect(row?.status).toBe('queued');
    expect(row?.attempts).toBe(1);
    expect(row?.lastError).toBe('delivery exploded');
    expect(row?.lockedAt).toBeNull();
    expect(row?.availableAt.getTime()).toBeGreaterThan(Date.now());
  });

  it('backs off exponentially up to an hour with at most 20% jitter', async () => {
    const firstClaimAt = Date.now();
    const [firstClaim] = await claimBatch(db, 10);
    await markFailed(db, eventId, 'delivery exploded', firstClaim!.lockedAt!);
    const firstRow = await eventRow(db);
    const firstDelay = firstRow!.availableAt.getTime() - firstClaimAt;
    expect(firstDelay).toBeGreaterThanOrEqual(1900);
    expect(firstDelay).toBeLessThanOrEqual(2600);

    const laterLock = new Date(Date.now() - 1);
    await db
      .update(outbox)
      .set({ attempts: 12, status: 'processing', lockedAt: laterLock })
      .where(eq(outbox.id, eventId));
    const laterClaimAt = Date.now();
    await markFailed(db, eventId, 'delivery exploded', laterLock, {}, 13);
    const laterRow = await eventRow(db);
    const laterDelay = laterRow!.availableAt.getTime() - laterClaimAt;
    expect(laterDelay).toBeGreaterThanOrEqual(3590_000);
    expect(laterDelay).toBeLessThanOrEqual(4340_000);
  });

  it('terminalizes a row once the attempt limit is reached', async () => {
    const [claimed] = await claimBatch(db, 10);
    await markFailed(db, eventId, 'delivery exploded', claimed!.lockedAt!, {}, 1);

    const row = await eventRow(db);
    expect(row?.status).toBe('failed');
    expect(row?.lastError).toBe('delivery exploded');
    expect(row?.lockedAt).toBeNull();
  });

  it('retries 20 times before terminalizing by default', async () => {
    const [claimed] = await claimBatch(db, 10);
    await markFailed(db, eventId, 'delivery exploded', claimed!.lockedAt!);
    expect((await eventRow(db))?.status).toBe('queued');

    for (const attempts of [8, 19, 20]) {
      const lock = new Date(Date.now() - 1);
      await db
        .update(outbox)
        .set({ attempts, status: 'processing', lockedAt: lock })
        .where(eq(outbox.id, eventId));
      await markFailed(db, eventId, 'delivery exploded', lock);
      expect((await eventRow(db))?.status).toBe(attempts === 20 ? 'failed' : 'queued');
    }
  });

  it('marks a claimed row done', async () => {
    const [claimed] = await claimBatch(db, 10);
    await markDone(db, eventId, claimed!.lockedAt!);

    const row = await eventRow(db);
    expect(row?.status).toBe('done');
    expect(row?.processedAt).toBeInstanceOf(Date);
    expect(row?.lockedAt).toBeNull();
  });

  it('ignores a stale claim token after the row was reclaimed', async () => {
    const [first] = await claimBatch(db, 10);
    await db
      .update(outbox)
      .set({ lockedAt: new Date(Date.now() - 10 * 60_000) })
      .where(eq(outbox.id, eventId));
    const [second] = await claimBatch(db, 10);
    await markDone(db, eventId, first!.lockedAt!);

    const row = await eventRow(db);
    expect(row?.status).toBe('processing');
    expect(row?.lockedAt?.getTime()).toBe(second!.lockedAt!.getTime());
  });

  it('reclaims an internal event with its data intact after a non-final failure', async () => {
    const internal = EventEnvelope.parse({
      specversion: '1.0',
      id: eventId,
      type: 'temari.auth.otp_requested.v1',
      source: 'temari/system',
      subject: `otp/${eventId}`,
      time: '2026-12-03T18:00:00Z',
      data: { email: 'broker@temari.local', code: '123456' },
      temariactor: { type: 'system', id: 'test_runner' },
      temaricorrelation: 'cmd_test_correlation',
    });
    await db.update(outbox).set({ type: internal.type, envelope: internal });

    const [claimed] = await claimBatch(db, 10);
    await markFailed(db, eventId, 'delivery exploded', claimed!.lockedAt!);

    // Skip the backoff wait: the row is queued a few seconds from now.
    await db
      .update(outbox)
      .set({ availableAt: new Date(Date.now() - 1) })
      .where(eq(outbox.id, eventId));

    const [reclaimed] = await claimBatch(db, 10);
    expect(reclaimed?.attempts).toBe(2);
    expect(reclaimed?.envelope.data).toEqual(internal.data);
  });

  it('scrubs internal payloads when a delivery terminally fails', async () => {
    const internal = EventEnvelope.parse({
      specversion: '1.0',
      id: eventId,
      type: 'temari.auth.otp_requested.v1',
      source: 'temari/system',
      subject: `otp/${eventId}`,
      time: '2026-12-03T18:00:00Z',
      data: { email: 'broker@temari.local', code: '123456', expires_at: '2026-12-03T18:10:00Z' },
      temariactor: { type: 'system', id: 'test_runner' },
      temaricorrelation: 'cmd_test_correlation',
    });
    await db.update(outbox).set({ type: internal.type, envelope: internal });

    const [claimed] = await claimBatch(db, 10);
    await markFailed(db, eventId, 'delivery exploded', claimed!.lockedAt!, {}, 1);

    const row = await eventRow(db);
    expect(row?.status).toBe('failed');
    expect(row?.envelope.data).toBeNull();
  });

  it('backfills lanes on queued rows written before lanes existed', async () => {
    const connectionId = '018f0000-0000-7000-8000-0000000000c1';
    const subscriptionId = '018f0000-0000-7000-8000-0000000000d1';
    const rows = [
      ['temari.message.outbound_requested.v1', { connection_id: connectionId }, 'queued'],
      ['temari.webhook.delivery_requested.v1', { subscription_id: subscriptionId }, 'processing'],
      ['temari.inbound.received.v1', { connection_id: connectionId }, 'queued'],
      ['temari.inbound.transformed.v1', { connection_id: connectionId }, 'queued'],
      ['temari.inbound.received.v1', { connection_id: connectionId }, 'done'],
    ] as const;
    const ids: string[] = [];
    for (const [type, data, status] of rows) {
      const id = crypto.randomUUID();
      ids.push(id);
      await db.insert(outbox).values({
        id, accountId, type, subject: 's', status,
        envelope: { ...envelope, id, type, data } as never,
      });
    }

    const file = new URL('../drizzle/0046_backfill_outbox_lanes.sql', import.meta.url);
    await db.execute(sql.raw(readFileSync(file, 'utf8')));

    const lanes = await Promise.all(ids.map(async (id) =>
      (await db.select().from(outbox).where(eq(outbox.id, id)))[0]?.lane));
    expect(lanes).toEqual([
      `send:${connectionId}`, `webhook:${subscriptionId}`,
      `ingest:${connectionId}`, `ingest:${connectionId}`, null,
    ]);
  });
});
