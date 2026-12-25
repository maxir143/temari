import { z } from 'zod';
import { Metadata } from '../common.ts';
import { LeadLogCategory } from '../commands/lead.ts';

export const leadLogList = {
  name: 'lead.log_list',
  description: 'Call to read the entries recorded for a lead, newest first, optionally filtered by category. Each entry returns its linked properties with name, public place and active; an unknown lead is not found.',
  input: z.object({
    lead_id: z.uuid(),
    category: LeadLogCategory.optional(),
    limit: z.number().int().min(1).max(50).default(20),
  }),
  output: z.object({
    items: z.array(z.object({
      log_id: z.uuid(),
      category: LeadLogCategory,
      occurred_at: z.iso.datetime(),
      properties: z.array(z.object({
        property_id: z.uuid(),
        name: z.string(),
        place: z.string().nullable(),
        active: z.boolean(),
      })),
      summary: z.string().nullable(),
      metadata: Metadata,
    })),
  }),
} as const;
