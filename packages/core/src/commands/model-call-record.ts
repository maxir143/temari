import { modelCallRecord } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { leads, modelCalls } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import type { Handler } from '../pipeline.ts';

export const modelCallRecordHandler: Handler = async (tx, input, ctx) => {
  const parsed = modelCallRecord.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  // The worker logs calls as { type: 'system' } with an accountId; user-facing callers go through the worker.
  if (ctx.actor.type === 'user') throw new CommandError('forbidden');

  if (parsed.lead_id) {
    const [lead] = await tx
      .select({ id: leads.id })
      .from(leads)
      .where(and(eq(leads.id, parsed.lead_id), eq(leads.accountId, ctx.accountId)))
      .limit(1);
    if (!lead) throw new CommandError('invalid_input', 'lead not found');
  }

  const id = newId();
  await tx.insert(modelCalls).values({
    id,
    accountId: ctx.accountId,
    leadId: parsed.lead_id ?? null,
    purpose: parsed.purpose,
    model: parsed.model,
    slot: parsed.slot,
    provider: parsed.provider,
    promptVersion: parsed.prompt_version,
    inputTokens: parsed.input_tokens,
    outputTokens: parsed.output_tokens,
    cacheReadTokens: parsed.cache_read_tokens,
    cacheWriteTokens: parsed.cache_write_tokens,
    reasoningTokens: parsed.reasoning_tokens,
    latencyMs: parsed.latency_ms,
    outcome: parsed.outcome,
    error: parsed.error ?? null,
  });

  return { output: { model_call_id: id }, events: [] };
};
