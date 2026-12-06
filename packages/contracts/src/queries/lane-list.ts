import { z } from 'zod';

export const laneList = {
  name: 'lane.list',
  input: z.object({}),
  output: z.object({
    items: z.array(z.object({
      lane: z.string(),
      state: z.enum(['closed', 'open', 'half_open']),
      consecutive_failures: z.number().int().min(0),
      opened_at: z.iso.datetime().nullable(),
      probe_at: z.iso.datetime().nullable(),
      last_error: z.string().nullable(),
      queued: z.number().int().min(0),
      oldest_queued_at: z.iso.datetime().nullable(),
    })),
  }),
} as const;
