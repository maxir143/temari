import { tokenUsageRecord } from '@temari/contracts';
import { sql } from 'drizzle-orm';
import { tokenUsage } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

export const tokenUsageRecordHandler: Handler = async (tx, input, ctx) => {
  const parsed = tokenUsageRecord.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (ctx.actor.type === 'user') throw new CommandError('forbidden');

  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  await tx.insert(tokenUsage).values({
    accountId: ctx.accountId,
    day,
    inputTokens: parsed.input_tokens,
    outputTokens: parsed.output_tokens,
    updatedAt: now,
  }).onConflictDoUpdate({
    target: [tokenUsage.accountId, tokenUsage.day],
    set: {
      inputTokens: sql`${tokenUsage.inputTokens} + ${parsed.input_tokens}`,
      outputTokens: sql`${tokenUsage.outputTokens} + ${parsed.output_tokens}`,
      updatedAt: now,
    },
  });

  return { output: { day }, events: [] };
};
