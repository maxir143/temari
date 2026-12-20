import { usageSummary } from '@temari/contracts';
import { and, desc, eq, gte, lt, sql } from 'drizzle-orm';
import { modelCalls } from '../db/schema.ts';
import type { QueryHandler } from './pipeline.ts';

type Counter = {
  calls: number;
  errorCalls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
};

const empty = (): Counter => ({
  calls: 0,
  errorCalls: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  reasoningTokens: 0,
});

const counters = (row: Counter) => ({
  calls: row.calls,
  error_calls: row.errorCalls,
  input_tokens: row.inputTokens,
  output_tokens: row.outputTokens,
  cache_read_tokens: row.cacheReadTokens,
  cache_write_tokens: row.cacheWriteTokens,
  reasoning_tokens: row.reasoningTokens,
});

export const usageSummaryHandler: QueryHandler = async (tx, input, ctx) => {
  const parsed = usageSummary.input.parse(input);
  const start = new Date(`${parsed.from}T00:00:00.000Z`);
  const end = new Date(`${parsed.to}T00:00:00.000Z`);
  end.setUTCDate(end.getUTCDate() + 1);

  const day = sql<string>`to_char(${modelCalls.createdAt} at time zone 'UTC', 'YYYY-MM-DD')`;
  const rows = await tx
    .select({
      day,
      provider: modelCalls.provider,
      model: modelCalls.model,
      slot: modelCalls.slot,
      calls: sql<number>`count(*)::int`,
      errorCalls: sql<number>`count(*) filter (where ${modelCalls.outcome} = 'error')::int`,
      inputTokens: sql<number>`coalesce(sum(${modelCalls.inputTokens}), 0)::int`,
      outputTokens: sql<number>`coalesce(sum(${modelCalls.outputTokens}), 0)::int`,
      cacheReadTokens: sql<number>`coalesce(sum(${modelCalls.cacheReadTokens}), 0)::int`,
      cacheWriteTokens: sql<number>`coalesce(sum(${modelCalls.cacheWriteTokens}), 0)::int`,
      reasoningTokens: sql<number>`coalesce(sum(${modelCalls.reasoningTokens}), 0)::int`,
    })
    .from(modelCalls)
    .where(and(
      eq(modelCalls.accountId, ctx.accountId),
      gte(modelCalls.createdAt, start),
      lt(modelCalls.createdAt, end),
    ))
    .groupBy(day, modelCalls.provider, modelCalls.model, modelCalls.slot)
    .orderBy(desc(day), modelCalls.provider, modelCalls.model, modelCalls.slot);

  const totals = new Map<string, Counter>();
  for (const row of rows) {
    const counter: Counter = {
      calls: Number(row.calls),
      errorCalls: Number(row.errorCalls),
      inputTokens: Number(row.inputTokens),
      outputTokens: Number(row.outputTokens),
      cacheReadTokens: Number(row.cacheReadTokens),
      cacheWriteTokens: Number(row.cacheWriteTokens),
      reasoningTokens: Number(row.reasoningTokens),
    };
    const total = totals.get(row.provider) ?? empty();
    total.calls += counter.calls;
    total.errorCalls += counter.errorCalls;
    total.inputTokens += counter.inputTokens;
    total.outputTokens += counter.outputTokens;
    total.cacheReadTokens += counter.cacheReadTokens;
    total.cacheWriteTokens += counter.cacheWriteTokens;
    total.reasoningTokens += counter.reasoningTokens;
    totals.set(row.provider, total);
  }

  return {
    rows: rows.map((row) => ({
      day: row.day,
      provider: row.provider,
      model: row.model,
      slot: row.slot,
      ...counters({
        calls: Number(row.calls),
        errorCalls: Number(row.errorCalls),
        inputTokens: Number(row.inputTokens),
        outputTokens: Number(row.outputTokens),
        cacheReadTokens: Number(row.cacheReadTokens),
        cacheWriteTokens: Number(row.cacheWriteTokens),
        reasoningTokens: Number(row.reasoningTokens),
      }),
    })),
    totals: [...totals.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([provider, total]) => ({ provider, ...counters(total) })),
  };
};
