import { z } from 'zod';

export const leadOptOut = {
  name: 'lead.opt_out',
  description: 'Call when a lead asks to unsubscribe or a human cancels automated contact. Sets the assistant state to opted_out, clears any pending baja intent and fails queued messages; only a human lead.opt_in restores it.',
  input: z.object({ lead_id: z.uuid() }),
  output: z.object({ lead_id: z.uuid() }),
} as const;

export const leadOptIn = {
  name: 'lead.opt_in',
  description: 'Call after a human confirms an opted-out lead wants automated contact again. Only valid while the assistant state is opted_out; sets it to active and records the reason on the event.',
  input: z.object({
    lead_id: z.uuid(),
    reason: z.string().trim().min(1).max(500),
  }),
  output: z.object({ lead_id: z.uuid() }),
} as const;

export const leadOptOutResolve = {
  name: 'lead.opt_out_resolve',
  description: 'Call to clear a pending baja intent recorded from an inbound message without changing the assistant state. Use after a human handles the request; lead.opt_out is what actually opts the lead out.',
  input: z.object({ lead_id: z.uuid() }),
  output: z.object({ lead_id: z.uuid() }),
} as const;
