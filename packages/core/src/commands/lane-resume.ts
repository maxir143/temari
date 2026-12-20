import { laneResume } from '@temari/contracts';
import { and, eq, sql } from 'drizzle-orm';
import { outbox, outboxLanes } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

export const laneResumeHandler: Handler = async (tx, input, ctx) => {
  const { lane } = laneResume.input.parse(input);
  if (!ctx.accountId || (ctx.actor.type !== 'api_key' && ctx.actor.type !== 'operator')) {
    throw new CommandError('forbidden');
  }

  const [row] = await tx
    .select({ state: outboxLanes.state })
    .from(outboxLanes)
    .where(and(eq(outboxLanes.accountId, ctx.accountId), eq(outboxLanes.lane, lane)))
    .for('update');
  if (!row) throw new CommandError('not_found', 'lane not found');
  if (row.state === 'closed') return { output: { lane, resumed: false }, events: [] };

  await tx
    .update(outboxLanes)
    .set({
      state: 'closed',
      consecutiveFailures: 0,
      cooldownSeconds: 900,
      openedAt: null,
      probeAt: null,
      updatedAt: sql`now()`,
    })
    .where(and(eq(outboxLanes.accountId, ctx.accountId), eq(outboxLanes.lane, lane)));
  await tx
    .update(outbox)
    .set({ availableAt: sql`now()` })
    .where(and(
      eq(outbox.accountId, ctx.accountId),
      eq(outbox.lane, lane),
      eq(outbox.status, 'queued'),
    ));

  return {
    output: { lane, resumed: true },
    events: [{
      type: 'temari.lane.closed.v1' as const,
      accountId: ctx.accountId,
      subject: `lane/${lane}`,
      data: { lane, closed_by: 'resume' },
    }],
  };
};
