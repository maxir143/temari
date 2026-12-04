import { leadAssistantClaim } from '@temari/contracts';
import { and, eq, isNull, lt, or, sql } from 'drizzle-orm';
import { leads } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import type { Handler } from '../pipeline.ts';

/**
 * Internal: one atomic UPDATE fences the run. A second claimant gets null while
 * the lease is held; an expired lease is available again. A failed claim throws
 * so the outbox retries the trigger later.
 */
export const leadAssistantClaimHandler: Handler = async (tx, input, ctx) => {
  const parsed = leadAssistantClaim.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const runId = newId();
  const [row] = await tx.update(leads)
    .set({
      assistantRunId: runId,
      assistantRunUntil: sql`now() + ${parsed.ttl_seconds} * interval '1 second'`,
    })
    .where(and(
      eq(leads.id, parsed.lead_id),
      eq(leads.accountId, ctx.accountId),
      or(isNull(leads.assistantRunUntil), lt(leads.assistantRunUntil, sql`now()`)),
    ))
    .returning({ runId: leads.assistantRunId });

  return { output: { run_id: row?.runId ?? null }, events: [] };
};
