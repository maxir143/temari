import { usageSummary } from '@temari/contracts';
import { and, desc, eq, gte, lte } from 'drizzle-orm';
import { tokenUsage } from '../db/schema.ts';
import type { QueryHandler } from './pipeline.ts';

export const usageSummaryHandler: QueryHandler = async (tx, input, ctx) => {
  const parsed = usageSummary.input.parse(input);

  const rows = await tx
    .select({
      day: tokenUsage.day,
      inputTokens: tokenUsage.inputTokens,
      outputTokens: tokenUsage.outputTokens,
    })
    .from(tokenUsage)
    .where(and(
      eq(tokenUsage.accountId, ctx.accountId),
      gte(tokenUsage.day, parsed.from),
      lte(tokenUsage.day, parsed.to),
    ))
    .orderBy(desc(tokenUsage.day));

  let inputTokens = 0;
  let outputTokens = 0;
  const mapped = rows.map((row) => {
    inputTokens += Number(row.inputTokens);
    outputTokens += Number(row.outputTokens);
    return {
      day: row.day,
      input_tokens: Number(row.inputTokens),
      output_tokens: Number(row.outputTokens),
    };
  });

  return {
    rows: mapped,
    totals: { input_tokens: inputTokens, output_tokens: outputTokens },
  };
};
