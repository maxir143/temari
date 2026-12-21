import { events, isInternalEvent, type EventType } from '@temari/contracts';
import { and, eq, inArray, lt, lte, or, sql, type SQL } from 'drizzle-orm';
import type { Db } from './db/client.ts';
import { outbox, outboxLanes } from './db/schema.ts';
import type { Tx } from './db/scope.ts';
import { outboxRow, type EmittedEvent } from './pipeline.ts';

export type ClaimedEvent = typeof outbox.$inferSelect;

const internalEventTypes = (Object.keys(events) as EventType[]).filter(isInternalEvent);

const FAILURES_TO_OPEN = 5;
const COOLDOWN_SECONDS = 900;
const MAX_COOLDOWN_SECONDS = 21600;
const LANE_ACTOR = { type: 'system', id: 'outbox_lanes' } as const;

const LANED_TYPES = [
  { type: 'temari.webhook.delivery_requested.v1', prefix: 'webhook', id: 'subscription_id' },
  { type: 'temari.inbound.received.v1', prefix: 'ingest', id: 'connection_id' },
  { type: 'temari.inbound.transformed.v1', prefix: 'ingest', id: 'connection_id' },
] as const;
const lanedTypeNames = sql.join(LANED_TYPES.map(({ type }) => sql`${type}`), sql`, `);
const laneSourceId = sql`case ${outbox.type} ${sql.join(
  LANED_TYPES.map(({ type, id }) => sql`when ${type} then (${outbox.envelope}->'data'->>${id})`),
  sql` `,
)} end`;

const claimable = or(
  and(eq(outbox.status, 'queued'), lte(outbox.availableAt, sql`now()`)),
  and(eq(outbox.status, 'processing'), lt(outbox.lockedAt, sql`now() - interval '5 minutes'`)),
);

// One statement: the row locks taken by SKIP LOCKED live until this UPDATE ends.
// Two statements would release them after the SELECT and let two workers claim one row.
function claimWhere(tx: Tx, where: SQL | undefined, limit: number): Promise<ClaimedEvent[]> {
  const candidates = tx.$with('outbox_candidates').as(
    tx
      .select({ id: outbox.id })
      .from(outbox)
      .where(where)
      .orderBy(outbox.availableAt)
      .limit(limit)
      .for('update', { skipLocked: true }),
  );

  return tx
    .with(candidates)
    .update(outbox)
    .set({
      status: 'processing',
      // Millisecond precision survives the JS Date round trip; the fence compares it exactly.
      lockedAt: sql`date_trunc('milliseconds', now())`,
      attempts: sql`attempts + 1`,
    })
    .where(inArray(outbox.id, sql`(select id from ${candidates})`))
    .returning();
}

// Not one statement: probe selection needs a lane row lock. SKIP LOCKED on the lane rows
// lets exactly one worker flip open -> half_open and claim that lane's single probe row;
// the flip and the claim share one transaction, so a lane with nothing to probe reverts to open.
export async function claimBatch(db: Db, limit: number): Promise<ClaimedEvent[]> {
  return db.transaction(async (tx) => {
    // Migration 0046 runs once; old-build writes during cutover or rollback still need the breaker.
    await tx.execute(sql`
      UPDATE ${outbox} SET lane = CASE ${outbox.type}
        ${sql.join(
          LANED_TYPES.map(({ type, prefix, id }) =>
            sql`when ${type} then ${`${prefix}:`}::text || (${outbox.envelope}->'data'->>${id})`),
          sql` `,
        )}
      END
      WHERE ${outbox.lane} IS NULL
        AND (
          ${outbox.status} = 'queued'
          OR (${outbox.status} = 'processing' AND ${outbox.lockedAt} < now() - interval '5 minutes')
        )
        AND ${outbox.type} IN (${lanedTypeNames})
        AND ${laneSourceId} IS NOT NULL
    `);

    const due = tx.$with('due_lanes').as(
      tx
        .select({ accountId: outboxLanes.accountId, lane: outboxLanes.lane })
        .from(outboxLanes)
        .where(and(
          or(
            and(eq(outboxLanes.state, 'open'), lte(outboxLanes.probeAt, sql`now()`)),
            // A probe worker that crashed leaves the lane half_open: probe again after the stale-lock window.
            and(eq(outboxLanes.state, 'half_open'), lt(outboxLanes.updatedAt, sql`now() - interval '5 minutes'`)),
          ),
          // An empty due lane must not take a probe slot away from a lane with work.
          sql`exists (
            select 1 from ${outbox}
            where ${outbox.accountId} = ${outboxLanes.accountId}
              and ${outbox.lane} = ${outboxLanes.lane}
              and ${claimable}
          )`,
        ))
        .limit(limit)
        .for('update', { skipLocked: true }),
    );
    const probeLanes = await tx
      .with(due)
      .update(outboxLanes)
      .set({ state: 'half_open', updatedAt: sql`now()` })
      .where(sql`(${outboxLanes.accountId}, ${outboxLanes.lane}) in (select account_id, lane from ${due})`)
      .returning({ accountId: outboxLanes.accountId, lane: outboxLanes.lane });

    const probes: ClaimedEvent[] = [];
    for (const { accountId, lane } of probeLanes) {
      const [row] = await claimWhere(
        tx,
        and(eq(outbox.accountId, accountId), eq(outbox.lane, lane), claimable),
        1,
      );
      if (row) {
        probes.push(row);
        await tx
          .update(outboxLanes)
          .set({ probeOutboxId: row.id, probeLockedAt: row.lockedAt })
          .where(and(eq(outboxLanes.accountId, accountId), eq(outboxLanes.lane, lane)));
      } else {
        await tx
          .update(outboxLanes)
          .set({ state: 'open' })
          .where(and(eq(outboxLanes.accountId, accountId), eq(outboxLanes.lane, lane)));
      }
    }

    // A null-lane laned row may have been written after the backfill; let the next batch lane it.
    const closedOrNoLane = sql`((${outbox.lane} is not null and not exists (
      select 1 from ${outboxLanes}
      where ${outboxLanes.accountId} = ${outbox.accountId}
        and ${outboxLanes.lane} = ${outbox.lane}
        and ${outboxLanes.state} <> 'closed'
    )) or (${outbox.lane} is null and (
      ${outbox.type} not in (${lanedTypeNames}) or ${laneSourceId} is null
    )))`;
    const remaining = limit - probes.length;
    if (remaining <= 0) return probes;
    return [...probes, ...await claimWhere(tx, and(claimable, closedOrNoLane), remaining)];
  });
}

async function emitLaneEvent(tx: Tx, event: EmittedEvent): Promise<void> {
  await tx.insert(outbox).values(outboxRow(event, LANE_ACTOR, `lane_${event.subject}`));
}

type LaneRow = typeof outboxLanes.$inferSelect;

async function lockLane(tx: Tx, accountId: string, lane: string, create: boolean): Promise<LaneRow | undefined> {
  if (create) await tx.insert(outboxLanes).values({ accountId, lane }).onConflictDoNothing();
  const [row] = await tx
    .select()
    .from(outboxLanes)
    .where(and(eq(outboxLanes.accountId, accountId), eq(outboxLanes.lane, lane)))
    .for('update');
  return row;
}

// The recorded probe is the only row whose outcome moves a half_open lane.
function isProbeRow(lane: LaneRow, id: string, lockedAt: Date): boolean {
  return lane.state === 'half_open'
    && lane.probeOutboxId === id
    && lane.probeLockedAt?.getTime() === lockedAt.getTime();
}

// Keep a code such as `upstream 503`; raw error text can carry tokens or addresses.
const reduceError = (error: string): string => /^[a-z_]+ \d{3}\b/.exec(error)?.[0] ?? 'error';

// A regular row only counts while the lane is closed; the probe reopens the lane with a doubled cooldown.
async function countLaneFailure(
  tx: Tx,
  current: LaneRow,
  error: string,
  probe: boolean,
): Promise<void> {
  if (!probe && current.state !== 'closed') return;
  const { accountId, lane } = current;
  const failures = current.consecutiveFailures + 1;
  if (!probe && failures < FAILURES_TO_OPEN) {
    await tx
      .update(outboxLanes)
      .set({ consecutiveFailures: failures, updatedAt: sql`now()` })
      .where(and(eq(outboxLanes.accountId, accountId), eq(outboxLanes.lane, lane)));
    return;
  }

  const cooldown = probe
    ? Math.min(current.cooldownSeconds * 2, MAX_COOLDOWN_SECONDS)
    : current.cooldownSeconds;
  const [opened] = await tx
    .update(outboxLanes)
    .set({
      state: 'open',
      consecutiveFailures: failures,
      cooldownSeconds: cooldown,
      openedAt: sql`now()`,
      probeAt: sql`now() + ${cooldown} * interval '1 second'`,
      lastError: reduceError(error),
      probeOutboxId: null,
      probeLockedAt: null,
      updatedAt: sql`now()`,
    })
    .where(and(eq(outboxLanes.accountId, accountId), eq(outboxLanes.lane, lane)))
    .returning({ openedAt: outboxLanes.openedAt, probeAt: outboxLanes.probeAt });
  await emitLaneEvent(tx, {
    type: 'temari.lane.opened.v1',
    accountId,
    subject: `lane/${lane}`,
    data: {
      lane,
      opened_at: opened!.openedAt!.toISOString(),
      probe_at: opened!.probeAt!.toISOString(),
    },
  });
}

/** `unknown`: the work may have happened (ambiguous send). Ack the row, but never as a lane success. */
export async function markDone(
  db: Db,
  id: string,
  lockedAt: Date,
  { unknown = false }: { unknown?: boolean } = {},
): Promise<void> {
  await db.transaction(async (tx) => {
    // postgres-js rejects Date params in raw sql; PGlite does not.
    const done = await tx
      .update(outbox)
      .set({
        status: 'done',
        processedAt: sql`now()`,
        lockedAt: null,
        envelope: sql`CASE WHEN ${inArray(outbox.type, internalEventTypes)}
          THEN jsonb_set(envelope, '{data}', 'null'::jsonb) ELSE envelope END`,
      })
      .where(and(
        eq(outbox.id, id),
        eq(outbox.status, 'processing'),
        eq(outbox.lockedAt, sql`${lockedAt.toISOString()}::timestamptz`),
      ))
      .returning({ accountId: outbox.accountId, lane: outbox.lane });
    const { accountId, lane } = done[0] ?? {};
    if (!accountId || !lane) return;

    const before = await lockLane(tx, accountId, lane, unknown);
    if (!before) return;
    const probe = isProbeRow(before, id, lockedAt);

    if (unknown) {
      await countLaneFailure(tx, before, 'error', probe);
      return;
    }
    if (!probe) {
      if (before.state === 'closed') {
        await tx
          .update(outboxLanes)
          .set({ consecutiveFailures: 0, updatedAt: sql`now()` })
          .where(and(eq(outboxLanes.accountId, accountId), eq(outboxLanes.lane, lane)));
      }
      return;
    }

    await tx
      .update(outboxLanes)
      .set({
        state: 'closed',
        consecutiveFailures: 0,
        cooldownSeconds: COOLDOWN_SECONDS,
        openedAt: null,
        probeAt: null,
        probeOutboxId: null,
        probeLockedAt: null,
        updatedAt: sql`now()`,
      })
      .where(and(eq(outboxLanes.accountId, accountId), eq(outboxLanes.lane, lane)));
    await emitLaneEvent(tx, {
      type: 'temari.lane.closed.v1',
      accountId,
      subject: `lane/${lane}`,
      data: { lane, closed_by: 'probe' },
    });
  });
}

// Retry with capped exponential backoff (~9 h, up to ~11 h with jitter) before giving up on an event.
// A retryable failure on a laned row also counts toward opening the lane; non-retryable ones never do.
export async function markFailed(
  db: Db,
  id: string,
  error: string,
  lockedAt: Date,
  { retryable = false }: { retryable?: boolean } = {},
  maxAttempts = 20,
): Promise<'queued' | 'failed' | undefined> {
  return db.transaction(async (tx) => {
    const failed = await tx
      .update(outbox)
      .set({
        status: sql`CASE WHEN attempts >= ${maxAttempts} THEN 'failed' ELSE 'queued' END`,
        availableAt: sql`CASE
          WHEN attempts >= ${maxAttempts} THEN available_at
          ELSE now() + (least(power(2, attempts), 3600) * (1 + random() * 0.2)) * interval '1 second'
        END`,
        lastError: error,
        lockedAt: null,
        envelope: sql`CASE WHEN ${inArray(outbox.type, internalEventTypes)}
          AND attempts >= ${maxAttempts}
          THEN jsonb_set(envelope, '{data}', 'null'::jsonb) ELSE envelope END`,
      })
      .where(and(
        eq(outbox.id, id),
        eq(outbox.status, 'processing'),
        eq(outbox.lockedAt, sql`${lockedAt.toISOString()}::timestamptz`),
      ))
      .returning({ accountId: outbox.accountId, lane: outbox.lane, status: outbox.status });
    const { accountId, lane, status } = failed[0] ?? {};
    const outcome = status as 'queued' | 'failed' | undefined;
    if (!accountId || !lane) return outcome;

    const current = await lockLane(tx, accountId, lane, retryable);
    if (!current) return outcome;
    const probe = isProbeRow(current, id, lockedAt);
    if (!retryable && !probe) return outcome;
    await countLaneFailure(tx, current, error, probe);
    return outcome;
  });
}
