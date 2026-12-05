import { EventEnvelope, type EventType } from '@temari/contracts';
import { claimBatch, markDone, markFailed, type Db } from '@temari/core';
import type { Subscriber } from './subscribers.ts';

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
      await markFailed(
        db,
        row.id,
        error instanceof Error ? error.message : String(error),
        row.lockedAt!,
      );
    }
  }

  return rows.length;
}
