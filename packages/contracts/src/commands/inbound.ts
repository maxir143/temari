import { z } from 'zod';
import { CsvDuplicateStrategy } from './csv-file.ts';
import { leadIngest } from './lead.ts';
import { propertyUpsert } from './property.ts';
import { InboundMessage } from '../message.ts';

export const inboundAccept = {
  name: 'inbound.accept',
  description: 'Call when a raw payload arrives from a connection. It stores the payload verbatim as an inbound record; a repeated dedup key, or payload hash when none is given, returns the existing record.',
  input: z.object({
    connection_id: z.uuid(),
    payload: z.unknown(),
    dedup_key: z.string().max(200).optional(),
  }),
  output: z.object({ inbound_record_id: z.uuid(), duplicate: z.boolean() }),
} as const;

export const inboundTransform = {
  name: 'inbound.transform',
  description: 'Call to attach one neutral lead, property, message or an error to a received inbound record. Exactly one is required; an error blocks the record at the transform phase.',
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
  description: 'Call to apply a transformed inbound record as a lead, property or message. A load error blocks the record at the load phase instead of leaving partial rows.',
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
  description: 'Call to retry a blocked, received or transformed inbound record. It emits the phase event needed to resume at transform or load, reusing a live event rather than duplicating it.',
  input: z.object({ inbound_record_id: z.uuid() }),
  output: z.object({ status: z.enum(['received', 'transformed']) }),
} as const;
