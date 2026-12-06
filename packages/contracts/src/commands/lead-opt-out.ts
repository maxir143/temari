import { z } from 'zod';

export const leadOptOut = {
  name: 'lead.opt_out',
  input: z.object({ lead_id: z.uuid() }),
  output: z.object({ lead_id: z.uuid() }),
} as const;

export const leadOptIn = {
  name: 'lead.opt_in',
  input: z.object({
    lead_id: z.uuid(),
    reason: z.string().trim().min(1).max(500),
  }),
  output: z.object({ lead_id: z.uuid() }),
} as const;

export const leadOptOutResolve = {
  name: 'lead.opt_out_resolve',
  input: z.object({ lead_id: z.uuid() }),
  output: z.object({ lead_id: z.uuid() }),
} as const;
