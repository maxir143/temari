import { z } from 'zod';
import { CsvDuplicateStrategy } from './csv-file.ts';
import { leadIngest } from './lead.ts';
import { propertyUpsert } from './property.ts';
import { InboundMessage } from '../message.ts';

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
  input: z.object({
    inbound_record_id: z.uuid(),
    lead: leadIngest.input.optional(),
    property: propertyUpsert.input.optional(),
    /** An inbound conversation message: the load phase resolves the lead from the address. */
    message: InboundMessage.optional(),
    error: z.string().max(500).optional(),
  }).refine((value) => (
    Number(value.lead !== undefined)
      + Number(value.property !== undefined)
      + Number(value.message !== undefined)
      + Number(value.error !== undefined)
  ) === 1, {
    message: 'exactly one of lead, property, message or error is required',
  }),
  output: z.object({ status: z.enum(['transformed', 'blocked']) }),
} as const;

export const inboundLoad = {
  name: 'inbound.load',
  input: z.object({
    inbound_record_id: z.uuid(),
    /** What a lead load does when the contact already belongs to a lead; csv files pass theirs. */
    duplicate_strategy: CsvDuplicateStrategy.optional(),
  }),
  output: z.object({
    status: z.enum(['loaded', 'blocked']),
    lead_id: z.uuid().optional(),
    property_id: z.uuid().optional(),
  }),
} as const;

export const inboundReplay = {
  name: 'inbound.replay',
  input: z.object({ inbound_record_id: z.uuid() }),
  output: z.object({ status: z.enum(['received', 'transformed']) }),
} as const;
