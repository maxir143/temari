import { events, isInternalEvent, type EventType } from '@temari/contracts';
import { and, eq, inArray, lt, lte, or, sql } from 'drizzle-orm';
import type { Db } from './db/client.ts';
import { outbox } from './db/schema.ts';

export type ClaimedEvent = typeof outbox.$inferSelect;

const internalEventTypes = (Object.keys(events) as EventType[]).filter(isInternalEvent);

export async function claimBatch(db: Db, limit: number): Promise<ClaimedEvent[]> {
  // One statement: the row locks taken by SKIP LOCKED live until this UPDATE ends.
  // Two statements would release them after the SELECT and let two workers claim one row.
  const candidates = db.$with('outbox_candidates').as(
    db
      .select({ id: outbox.id })
      .from(outbox)
      .where(
        or(
          and(eq(outbox.status, 'queued'), lte(outbox.availableAt, sql`now()`)),
          and(
            eq(outbox.status, 'processing'),
            lt(outbox.lockedAt, sql`now() - interval '5 minutes'`),
          ),
        ),
      )
      .orderBy(outbox.availableAt)
      .limit(limit)
      .for('update', { skipLocked: true }),
  );

  return db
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

export async function markDone(db: Db, id: string, lockedAt: Date): Promise<void> {
  // postgres-js rejects Date params in raw sql; PGlite does not.
  await db.execute(sql`
    UPDATE outbox SET
      status = 'done', processed_at = now(), locked_at = NULL,
      envelope = CASE WHEN ${inArray(outbox.type, internalEventTypes)}
        THEN jsonb_set(envelope, '{data}', 'null'::jsonb) ELSE envelope END
    WHERE id = ${id} AND status = 'processing' AND locked_at = ${lockedAt.toISOString()}::timestamptz
  `);
}

// Retry with capped exponential backoff (~9 h, up to ~11 h with jitter) before giving up on an event.
export async function markFailed(
  db: Db,
  id: string,
  error: string,
  lockedAt: Date,
  maxAttempts = 20,
): Promise<void> {
  await db.execute(sql`
    UPDATE outbox SET
      status = CASE WHEN attempts >= ${maxAttempts} THEN 'failed' ELSE 'queued' END,
      available_at = CASE
        WHEN attempts >= ${maxAttempts} THEN available_at
        ELSE now() + (least(power(2, attempts), 3600) * (1 + random() * 0.2)) * interval '1 second'
      END,
      last_error = ${error},
      locked_at = NULL,
      envelope = CASE WHEN ${inArray(outbox.type, internalEventTypes)}
        AND attempts >= ${maxAttempts}
        THEN jsonb_set(envelope, '{data}', 'null'::jsonb) ELSE envelope END
    WHERE id = ${id} AND status = 'processing' AND locked_at = ${lockedAt.toISOString()}::timestamptz
  `);
}
