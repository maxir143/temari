import { EventEnvelope } from '@temari/contracts';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { accounts, outbox, outboxLanes } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import { claimBatch, markDone, markFailed } from '../outbox.ts';
import { executeCommand, type CommandContext } from '../pipeline.ts';
import { executeQuery } from '../queries/pipeline.ts';
import { createTestDb } from '../testing.ts';

const LANE = 'ingest:conn-1';
const accountId = newId();

function envelope(id: string) {
  return EventEnvelope.parse({
    specversion: '1.0',
    id,
    type: 'temari.account.created.v1',
    source: `temari/accounts/${accountId}`,
    subject: `account/${accountId}`,
    time: '2026-12-03T18:00:00Z',
    data: { account_id: accountId, name: 'Test', country: 'MX' },
    temariactor: { type: 'system', id: 'test_runner' },
    temaricorrelation: 'cmd_test_correlation',
  });
}

async function seedRow(db: Db, lane: string | null): Promise<string> {
  const id = newId();
  await db.insert(outbox).values({
    id, accountId, type: 'temari.account.created.v1', subject: `account/${accountId}`,
    envelope: envelope(id), lane,
  });
  return id;
}

const retryable = { retryable: true };

/** Lane events are null-lane rows and would be claimed too; settle them so claims show only laned rows. */
async function claimLaned(db: Db, limit: number) {
  await db.update(outbox).set({ status: 'done' })
    .where(and(isNull(outbox.lane), eq(outbox.status, 'queued')));
  return claimBatch(db, limit);
}

/** Claims one row and fails it; backoff is skipped so the next claim can see the row again. */
async function failOnce(db: Db, opts: { retryable?: boolean } = retryable) {
  await db.update(outbox).set({ availableAt: new Date(Date.now() - 1) }).where(eq(outbox.status, 'queued'));
  const [row] = await claimLaned(db, 1);
  await markFailed(db, row!.id, 'vendor down', row!.lockedAt!, opts);
  return row!;
}

async function laneRow(db: Db) {
  const [row] = await db.select().from(outboxLanes)
    .where(and(eq(outboxLanes.accountId, accountId), eq(outboxLanes.lane, LANE)));
  return row;
}

async function laneEvents(db: Db, type: string) {
  const rows = await db.select().from(outbox).where(eq(outbox.type, type));
  return rows.map((row) => row.envelope.data);
}

async function openLane(db: Db) {
  for (let i = 0; i < 5; i++) await failOnce(db);
}

/** Moves probe_at into the past so the cooldown counts as elapsed. */
const elapseCooldown = (db: Db) =>
  db.update(outboxLanes).set({ probeAt: sql`now() - interval '1 second'` });

describe('outbox lanes', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
    await db.insert(accounts).values({ id: accountId, email: `${accountId}@example.test`, name: 'Test', country: 'MX', timezone: 'America/Mexico_City' });
  });

  it('opens after 5 retryable failures and stops claiming the lane', async () => {
    const first = await seedRow(db, LANE);
    await seedRow(db, LANE);
    await openLane(db);

    expect((await laneRow(db))?.state).toBe('open');
    const opened = await laneEvents(db, 'temari.lane.opened.v1');
    expect(opened).toMatchObject([{ lane: LANE }]);
    expect(opened[0]).not.toHaveProperty('last_error');
    expect((await laneRow(db))?.lastError).toBe('error');
    await db.update(outbox).set({ availableAt: new Date(Date.now() - 1) }).where(eq(outbox.status, 'queued'));
    const [before] = await db.select().from(outbox).where(eq(outbox.id, first));
    expect(await claimLaned(db, 10)).toEqual([]);
    const [after] = await db.select().from(outbox).where(eq(outbox.id, first));
    expect(after?.attempts).toBe(before?.attempts);
  });

  it('does not open on non-retryable failures', async () => {
    await seedRow(db, LANE);
    for (let i = 0; i < 6; i++) await failOnce(db, {});
    expect(await laneRow(db)).toBeUndefined();
    expect(await laneEvents(db, 'temari.lane.opened.v1')).toEqual([]);
  });

  it('claims null-lane rows while a lane is open', async () => {
    const laned = await seedRow(db, LANE);
    await openLane(db);
    const free = await seedRow(db, null);
    const ids = (await claimBatch(db, 10)).map((row) => row.id);
    expect(ids).toContain(free);
    expect(ids.every((id) => id === free || id !== laned)).toBe(true);
  });

  it('claims exactly one probe after probe_at and goes half_open', async () => {
    await seedRow(db, LANE);
    await seedRow(db, LANE);
    await openLane(db);
    await db.update(outbox).set({ availableAt: new Date(Date.now() - 1) }).where(eq(outbox.status, 'queued'));
    await elapseCooldown(db);

    const claimed = await claimLaned(db, 10);
    expect(claimed).toHaveLength(1);
    expect((await laneRow(db))?.state).toBe('half_open');
    expect(await claimLaned(db, 10)).toEqual([]);
  });

  // PGlite serializes transactions; this still guards the one-probe-per-lane path.
  it('gives two concurrent claim calls only one probe for a lane', async () => {
    await seedRow(db, LANE);
    await seedRow(db, LANE);
    await openLane(db);
    await db.update(outbox).set({ availableAt: new Date(Date.now() - 1) }).where(eq(outbox.status, 'queued'));
    await elapseCooldown(db);

    const [first, second] = await Promise.all([claimLaned(db, 10), claimLaned(db, 10)]);
    expect([...first, ...second].filter((row) => row.lane === LANE)).toHaveLength(1);
    expect((await laneRow(db))?.state).toBe('half_open');
  });

  it('re-probes a half_open lane whose probe worker crashed', async () => {
    await seedRow(db, LANE);
    await openLane(db);
    await db.update(outbox).set({ availableAt: new Date(Date.now() - 1) }).where(eq(outbox.status, 'queued'));
    await elapseCooldown(db);
    const [probe] = await claimLaned(db, 10);
    const stale = new Date(Date.now() - 10 * 60_000);
    await db.update(outbox).set({ lockedAt: stale }).where(eq(outbox.id, probe!.id));
    await db.update(outboxLanes).set({ updatedAt: stale });

    const [again] = await claimLaned(db, 10);
    expect(again?.id).toBe(probe!.id);
    expect((await laneRow(db))?.state).toBe('half_open');
    expect(await claimLaned(db, 10)).toEqual([]);
  });

  it('closes on probe success and emits lane.closed', async () => {
    await seedRow(db, LANE);
    await openLane(db);
    await db.update(outbox).set({ availableAt: new Date(Date.now() - 1) }).where(eq(outbox.status, 'queued'));
    await elapseCooldown(db);
    const [probe] = await claimLaned(db, 10);
    await markDone(db, probe!.id, probe!.lockedAt!);

    expect(await laneRow(db)).toMatchObject({ state: 'closed', consecutiveFailures: 0, cooldownSeconds: 900 });
    expect(await laneEvents(db, 'temari.lane.closed.v1')).toMatchObject([{ lane: LANE, closed_by: 'probe' }]);
  });

  it('doubles the cooldown when the probe fails', async () => {
    await seedRow(db, LANE);
    await openLane(db);
    await db.update(outbox).set({ availableAt: new Date(Date.now() - 1) }).where(eq(outbox.status, 'queued'));
    await elapseCooldown(db);
    const [probe] = await claimLaned(db, 10);
    await markFailed(db, probe!.id, 'still down', probe!.lockedAt!, retryable);

    expect(await laneRow(db)).toMatchObject({ state: 'open', cooldownSeconds: 1800, lastError: 'error' });
    expect(await laneEvents(db, 'temari.lane.opened.v1')).toHaveLength(2);
  });

  it('keeps a vendor status code as the lane error and drops the text', async () => {
    await seedRow(db, LANE);
    for (let i = 0; i < 5; i++) {
      await db.update(outbox).set({ availableAt: new Date(Date.now() - 1) }).where(eq(outbox.status, 'queued'));
      const [row] = await claimLaned(db, 1);
      await markFailed(db, row!.id, 'upstream 503 Bearer secret', row!.lockedAt!, retryable);
    }
    expect((await laneRow(db))?.lastError).toBe('upstream 503');
  });

  it('caps probes and the regular claim at the batch limit and leaves other due lanes open', async () => {
    const lanes = ['ingest:a', 'ingest:b', 'ingest:c'];
    for (const lane of lanes) {
      await seedRow(db, lane);
      await db.insert(outboxLanes).values({
        accountId, lane, state: 'open', probeAt: new Date(Date.now() - 1000),
      });
    }
    await seedRow(db, null);
    await db.update(outbox).set({ status: 'done' }).where(eq(outbox.type, 'temari.lane.opened.v1'));

    const claimed = await claimBatch(db, 2);
    expect(claimed).toHaveLength(2);
    expect(claimed.every((row) => row.lane !== null)).toBe(true);
    const states = (await db.select().from(outboxLanes)).map((row) => row.state).sort();
    expect(states).toEqual(['half_open', 'half_open', 'open']);
  });

  it('claims only remaining capacity for regular rows after probes', async () => {
    await seedRow(db, LANE);
    await openLane(db);
    await db.update(outbox).set({ availableAt: new Date(Date.now() - 1) }).where(eq(outbox.status, 'queued'));
    await elapseCooldown(db);
    await db.update(outbox).set({ status: 'done' }).where(isNull(outbox.lane));
    await seedRow(db, null);
    await seedRow(db, null);

    expect(await claimBatch(db, 2)).toHaveLength(2);
  });

  it('ignores a regular row finishing while the lane is half_open', async () => {
    const regular = await seedRow(db, LANE);
    const [regularClaim] = await claimLaned(db, 1);
    expect(regularClaim?.id).toBe(regular);
    await seedRow(db, LANE);
    await db.insert(outboxLanes).values({
      accountId, lane: LANE, state: 'half_open', cooldownSeconds: 900,
      probeOutboxId: newId(), probeLockedAt: new Date(),
    });

    await markDone(db, regularClaim!.id, regularClaim!.lockedAt!);
    expect(await laneRow(db)).toMatchObject({ state: 'half_open', cooldownSeconds: 900 });
    expect(await laneEvents(db, 'temari.lane.closed.v1')).toEqual([]);
  });

  it('does not double the cooldown when a regular row fails during half_open', async () => {
    await seedRow(db, LANE);
    const [regularClaim] = await claimLaned(db, 1);
    await db.insert(outboxLanes).values({
      accountId, lane: LANE, state: 'half_open', cooldownSeconds: 900,
      probeOutboxId: newId(), probeLockedAt: new Date(),
    });

    await markFailed(db, regularClaim!.id, 'x', regularClaim!.lockedAt!, retryable);
    expect(await laneRow(db)).toMatchObject({ state: 'half_open', cooldownSeconds: 900 });
  });

  it('counts an unknown outcome as a lane failure and reopens a probe', async () => {
    await seedRow(db, LANE);
    await openLane(db);
    await db.update(outbox).set({ availableAt: new Date(Date.now() - 1) }).where(eq(outbox.status, 'queued'));
    await elapseCooldown(db);
    const [probe] = await claimLaned(db, 10);
    await markDone(db, probe!.id, probe!.lockedAt!, { unknown: true });

    expect(await laneRow(db)).toMatchObject({ state: 'open', cooldownSeconds: 1800 });
    expect(await laneEvents(db, 'temari.lane.closed.v1')).toEqual([]);
    const [row] = await db.select().from(outbox).where(eq(outbox.id, probe!.id));
    expect(row?.status).toBe('done');
  });

  it('does not reset failures on an unknown outcome in a closed lane', async () => {
    await seedRow(db, LANE);
    await failOnce(db);
    await db.update(outbox).set({ availableAt: new Date(Date.now() - 1) }).where(eq(outbox.status, 'queued'));
    const [row] = await claimLaned(db, 1);
    await markDone(db, row!.id, row!.lockedAt!, { unknown: true });
    expect((await laneRow(db))?.consecutiveFailures).toBe(2);
  });

  it('reverts a probe with no claimable row to open', async () => {
    await seedRow(db, LANE);
    await openLane(db);
    await elapseCooldown(db); // the only row is still in backoff
    expect(await claimLaned(db, 10)).toEqual([]);
    expect((await laneRow(db))?.state).toBe('open');
  });
});

describe('lane.resume and lane.list', () => {
  let db: Db;
  const ctx = (type: 'operator' | 'assistant' | 'api_key', scopes: CommandContext['scopes'] = ['connections:write']): CommandContext => ({
    accountId, actor: { type, id: 'actor_1' }, correlationId: 'cmd_test_correlation', scopes,
  });

  beforeEach(async () => {
    db = await createTestDb();
    await db.insert(accounts).values({ id: accountId, email: `${accountId}@example.test`, name: 'Test', country: 'MX', timezone: 'America/Mexico_City' });
  });

  it('closes the lane, emits, and makes queued rows claimable now', async () => {
    await seedRow(db, LANE);
    await openLane(db);
    await db.update(outbox).set({ availableAt: new Date(Date.now() + 3_600_000) }).where(eq(outbox.status, 'queued'));

    await expect(executeCommand(db, 'lane.resume', { lane: LANE }, ctx('operator')))
      .resolves.toEqual({ lane: LANE, resumed: true });

    expect(await laneRow(db)).toMatchObject({ state: 'closed', consecutiveFailures: 0, cooldownSeconds: 900 });
    expect(await laneEvents(db, 'temari.lane.closed.v1')).toMatchObject([{ lane: LANE, closed_by: 'resume' }]);
    expect(await claimLaned(db, 10)).toHaveLength(1);
  });

  it('is a no-op without an event on a closed lane', async () => {
    await seedRow(db, LANE);
    await failOnce(db);
    await expect(executeCommand(db, 'lane.resume', { lane: LANE }, ctx('operator')))
      .resolves.toEqual({ lane: LANE, resumed: false });
    expect(await laneEvents(db, 'temari.lane.closed.v1')).toEqual([]);
  });

  it('refuses assistant actors and keys without connections:write, and unknown lanes', async () => {
    await seedRow(db, LANE);
    await openLane(db);
    await expect(executeCommand(db, 'lane.resume', { lane: LANE }, ctx('assistant')))
      .rejects.toMatchObject({ code: 'forbidden' });
    await expect(executeCommand(db, 'lane.resume', { lane: LANE }, ctx('api_key', ['leads:read', 'leads:write'])))
      .rejects.toBeInstanceOf(CommandError);
    await expect(executeCommand(db, 'lane.resume', { lane: 'nope' }, ctx('operator')))
      .rejects.toMatchObject({ code: 'not_found' });
    expect((await laneRow(db))?.state).toBe('open');
  });

  it('lists lanes with queue depth', async () => {
    await seedRow(db, LANE);
    await seedRow(db, LANE);
    await openLane(db);

    const { items } = await executeQuery(db, 'lane.list', {}, ctx('operator')) as { items: Record<string, unknown>[] };
    expect(items).toMatchObject([{
      lane: LANE, state: 'open', consecutive_failures: 5, queued: 2, last_error: 'error',
    }]);
    expect(items[0]?.oldest_queued_at).toEqual(expect.any(String));
    await expect(executeQuery(db, 'lane.list', {}, ctx('api_key', ['leads:read'])))
      .rejects.toMatchObject({ code: 'forbidden' });
  });
});
