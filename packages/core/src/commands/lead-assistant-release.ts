import { leadAssistantRelease } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { leads } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

/** Internal: only the current run can give the lead back to the next one. */
export const leadAssistantReleaseHandler: Handler = async (tx, input, ctx) => {
  const parsed = leadAssistantRelease.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const [row] = await tx.update(leads)
    .set({ assistantRunId: null, assistantRunUntil: null })
    .where(and(
      eq(leads.id, parsed.lead_id),
      eq(leads.accountId, ctx.accountId),
      eq(leads.assistantRunId, parsed.run_id),
    ))
    .returning({ id: leads.id });

  return { output: { released: Boolean(row) }, events: [] };
};
