import { z } from 'zod';
import { leadIngest } from './lead.ts';

export const inboundAccept = {
  name: 'inbound.accept',
  input: z.object({
    connection_id: z.uuid(),
    payload: z.unknown(),
    dedup_key: z.string().max(200).optional(),
  }),
  output: z.object({ inbound_record_id: z.uuid(), duplicate: z.boolean() }),
} as const;

export const inboundTransform = {
  name: 'inbound.transform',
  input: z
    .object({
      inbound_record_id: z.uuid(),
      lead: leadIngest.input.optional(),
      error: z.string().max(500).optional(),
    })
    .refine((value) => (value.lead === undefined) !== (value.error === undefined), {
      message: 'exactly one of lead or error is required',
    }),
  output: z.object({ status: z.enum(['transformed', 'blocked']) }),
} as const;

export const inboundLoad = {
  name: 'inbound.load',
  input: z.object({ inbound_record_id: z.uuid() }),
  output: z.object({ status: z.enum(['loaded', 'blocked']), lead_id: z.uuid().optional() }),
} as const;

export const inboundReplay = {
  name: 'inbound.replay',
  input: z.object({ inbound_record_id: z.uuid() }),
  output: z.object({ status: z.enum(['received', 'transformed']) }),
} as const;
