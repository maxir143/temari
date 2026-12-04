import { z } from 'zod';

export const leadOptOut = {
  name: 'lead.opt_out',
  input: z.object({ lead_id: z.uuid() }),
  output: z.object({ lead_id: z.uuid() }),
} as const;

export const leadOptOutResolve = {
  name: 'lead.opt_out_resolve',
  input: z.object({ lead_id: z.uuid() }),
  output: z.object({ lead_id: z.uuid() }),
} as const;
