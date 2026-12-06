import { laneList } from '@temari/contracts';
import { and, eq, inArray, min, sql } from 'drizzle-orm';
import { outbox, outboxLanes } from '../db/schema.ts';
import type { QueryHandler } from './pipeline.ts';

export const laneListHandler: QueryHandler = async (tx, input, ctx) => {
  laneList.input.parse(input);

  const lanes = await tx
    .select()
    .from(outboxLanes)
    .where(eq(outboxLanes.accountId, ctx.accountId))
    .orderBy(outboxLanes.lane);
  const counts = await tx
    .select({
      lane: outbox.lane,
      queued: sql<number>`count(*)::int`,
      oldest: min(outbox.createdAt),
    })
    .from(outbox)
    .where(and(
      eq(outbox.accountId, ctx.accountId),
      inArray(outbox.status, ['queued', 'processing']),
      inArray(outbox.lane, lanes.map((row) => row.lane)),
    ))
    .groupBy(outbox.lane);
  const byLane = new Map(counts.map((row) => [row.lane, row]));

  return {
    items: lanes.map((row) => ({
      lane: row.lane,
      state: row.state,
      consecutive_failures: row.consecutiveFailures,
      opened_at: row.openedAt?.toISOString() ?? null,
      probe_at: row.probeAt?.toISOString() ?? null,
      last_error: row.lastError,
      queued: byLane.get(row.lane)?.queued ?? 0,
      oldest_queued_at: byLane.get(row.lane)?.oldest?.toISOString() ?? null,
    })),
  };
};
