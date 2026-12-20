import { z } from 'zod';

const DAY_MS = 86_400_000;

const UsageCounters = {
  input_tokens: z.number().int(),
  output_tokens: z.number().int(),
} as const;

export const usageSummary = {
  name: 'usage.summary',
  description: 'Call to review account input and output token totals by UTC day. The date range is inclusive and capped at 90 days; no prompt or reply text is stored.',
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
      ...UsageCounters,
    })),
    totals: z.object(UsageCounters),
  }),
} as const;
