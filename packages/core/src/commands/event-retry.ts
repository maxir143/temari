import { eventRetry } from '@temari/contracts';
import { and, eq, sql } from 'drizzle-orm';
import { outbox } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

const ACTOR_TYPES = ['api_key', 'operator'];

export const eventRetryHandler: Handler = async (tx, input, ctx) => {
  const { event_id: eventId } = eventRetry.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (!ACTOR_TYPES.includes(ctx.actor.type)) throw new CommandError('forbidden');
  const accountId = ctx.accountId;

  const [row] = await tx
    .select({ status: outbox.status })
    .from(outbox)
    .where(and(eq(outbox.id, eventId), eq(outbox.accountId, accountId)));
  if (!row) throw new CommandError('not_found', 'event not found');

  const retried = await tx
    .update(outbox)
    .set({
      status: 'queued',
      attempts: 0,
      availableAt: sql`now()`,
      lockedAt: null,
      lastError: null,
    })
    .where(and(eq(outbox.id, eventId), eq(outbox.accountId, accountId), eq(outbox.status, 'failed')))
    .returning({ id: outbox.id });

  return { output: { event_id: eventId, retried: retried.length === 1 }, events: [] };
};
