import { EventEnvelope, type EventType } from '@temari/contracts';
import { RetryableError } from '@temari/adapters';
import { claimBatch, markDone, markFailed, type Db } from '@temari/core';
import { meter } from '@temari/core/telemetry';
import type { Subscriber } from './subscribers.ts';

/** An adapter retryable error, or any error that says `retryable: true`, opens a lane. */
function isRetryable(error: unknown): boolean {
  return error instanceof RetryableError
    || (error as { retryable?: unknown } | null)?.retryable === true;
}

export async function drainOnce(
  db: Db,
  subs: Partial<Record<EventType, Subscriber[]>> = {},
  batch = 10,
): Promise<number> {
  const rows = await claimBatch(db, batch);

  for (const row of rows) {
    try {
      const { envelope: raw } = row;
      const envelope = EventEnvelope.parse(raw);

      for (const subscriber of subs[envelope.type as EventType] ?? []) {
        await subscriber(envelope);
      }
      await markDone(db, row.id, row.lockedAt!);
      meter().createCounter('temari.outbox.processed').add(1, { type: row.type, outcome: 'done' });
    } catch (error) {
      const status = await markFailed(
        db,
        row.id,
        error instanceof Error ? error.message : String(error),
        row.lockedAt!,
        { retryable: isRetryable(error) },
      );
      meter().createCounter('temari.outbox.processed').add(1, {
        type: row.type,
        outcome: status === 'failed' ? 'failed' : 'retry',
      });
    }
  }

  return rows.length;
}
