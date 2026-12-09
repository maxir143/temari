import { setupStart } from '@temari/contracts';
import { eq } from 'drizzle-orm';
import { setupState } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

/** Idempotent: the first call persists the start, later calls return the same state. */
export const setupStartHandler: Handler = async (tx, input, ctx) => {
  setupStart.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const now = new Date();
  const inserted = await tx
    .insert(setupState)
    .values({ accountId: ctx.accountId, guideStartedAt: now })
    .onConflictDoNothing()
    .returning({ guideStartedAt: setupState.guideStartedAt });

  const startedAt = inserted[0]?.guideStartedAt ?? (await tx
    .select({ guideStartedAt: setupState.guideStartedAt })
    .from(setupState)
    .where(eq(setupState.accountId, ctx.accountId)))[0]?.guideStartedAt;
  if (!startedAt) throw new CommandError('not_found', 'setup_state_missing');

  return {
    output: { started_at: startedAt.toISOString(), already_started: inserted.length === 0 },
    events: [],
  };
};
