import { z } from 'zod';
import { ModelSlot, SecretProvider } from '../common.ts';

const DAY_MS = 86_400_000;

const UsageCounters = {
  calls: z.number().int(),
  error_calls: z.number().int(),
  input_tokens: z.number().int(),
  output_tokens: z.number().int(),
  cache_read_tokens: z.number().int(),
  cache_write_tokens: z.number().int(),
  reasoning_tokens: z.number().int(),
} as const;

export const usageSummary = {
  name: 'usage.summary',
  input: z.object({
    from: z.iso.date(),
    to: z.iso.date(),
  }).refine((value) => {
    const from = Date.parse(`${value.from}T00:00:00Z`);
    const to = Date.parse(`${value.to}T00:00:00Z`);
    return from <= to && to - from <= 90 * DAY_MS;
  }, { message: 'range must be at most 90 days', path: ['to'] }),
  output: z.object({
    rows: z.array(z.object({
      day: z.iso.date(),
      provider: SecretProvider,
      model: z.string(),
      slot: ModelSlot,
      ...UsageCounters,
    })),
    totals: z.array(z.object({
      provider: SecretProvider,
      ...UsageCounters,
    })),
  }),
} as const;
