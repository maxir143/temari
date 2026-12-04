import { z } from 'zod';
import { LeadFields } from './lead-list.ts';

export const leadGet = {
  name: 'lead.get',
  input: z.object({ lead_id: z.uuid() }),
  output: z.object({
    ...LeadFields.shape,
    opt_out_requested: z.boolean(),
    contacts: z.array(z.object({
      id: z.uuid(),
      kind: z.enum(['phone', 'email']),
      value: z.string(),
      label: z.string().nullable(),
      is_primary: z.boolean(),
      created_at: z.iso.datetime(),
    })),
    qualification: z.record(z.string(), z.unknown()).nullable(),
    inquiries: z.array(z.object({
      id: z.uuid(),
      source: z.string(),
      created_at: z.iso.datetime(),
      property_ref: z.string().nullable(),
    })),
    appointments: z.array(z.object({
      id: z.uuid(),
      status: z.literal('scheduled'),
      starts_at: z.iso.datetime(),
      ends_at: z.iso.datetime().nullable(),
      note: z.string().nullable(),
      user_id: z.uuid().nullable(),
    })),
  }),
} as const;
