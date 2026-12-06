import { EventEnvelope, type EventType } from '@temari/contracts';
import {
  GmailRetryableError,
  OutlookRetryableError,
  RetryableError,
  TwilioRetryableError,
} from '@temari/adapters';
import { claimBatch, markDone, markFailed, type Db } from '@temari/core';
import { OutcomeUnknown } from './outbound.ts';
import type { Subscriber } from './subscribers.ts';

/** Adapter retryable classes, or any error that says `retryable: true`, count toward opening a lane. */
function isRetryable(error: unknown): boolean {
  return error instanceof GmailRetryableError
    || error instanceof OutlookRetryableError
    || error instanceof TwilioRetryableError
    || error instanceof RetryableError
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
    } catch (error) {
      if (error instanceof OutcomeUnknown) {
        await markDone(db, row.id, row.lockedAt!, { unknown: true });
        continue;
      }
      await markFailed(
        db,
        row.id,
        error instanceof Error ? error.message : String(error),
        row.lockedAt!,
        { retryable: isRetryable(error) },
      );
    }
  }

  return rows.length;
}
