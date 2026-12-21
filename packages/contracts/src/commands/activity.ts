import { z } from 'zod';
import { MetadataPatch, RefId, RefSource, withRefPair } from '../common.ts';

const availabilitySlot = z.object({
  weekday: z.int().min(0).max(6),
  start_minute: z.int().min(0).max(1440),
  end_minute: z.int().min(0).max(1440),
});

export const availabilitySet = {
  name: 'availability.set',
  description: 'Call to set the Account weekly availability before booking visits or finding assistant slots. Replaces all existing windows; an empty list removes them.',
  input: z.object({
    timezone: z.string().min(1),
    slots: z.array(availabilitySlot).max(50),
  }),
  output: z.object({ slots: z.int() }),
} as const;

export const appointmentBook = {
  name: 'appointment.book',
  description: 'Call to schedule a visit for a lead. Needs an availability window, at least one hour of notice and room under the account visit capacity; a Ref pair makes retries idempotent, and booking moves the lead stage to appointment.',
  input: withRefPair(z.object({
    lead_id: z.uuid(),
    starts_at: z.iso.datetime({ offset: true }),
    duration_minutes: z.int().min(15).max(240).default(60),
    note: z.string().max(500).optional(),
    ref_source: RefSource.optional(),
    ref_id: RefId.optional(),
    metadata: MetadataPatch.optional(),
  })),
  output: z.object({
    activity_id: z.uuid(),
    starts_at: z.iso.datetime({ offset: true }),
    ends_at: z.iso.datetime({ offset: true }),
  }),
} as const;

export const appointmentCancel = {
  name: 'appointment.cancel',
  description: 'Call to cancel a scheduled visit. Only scheduled visits are affected, and the lead stage and assistant state stay unchanged.',
  input: z.object({
    activity_id: z.uuid(),
    reason: z.string().max(500).optional(),
  }),
  output: z.object({ activity_id: z.uuid() }),
} as const;

export const callLog = {
  name: 'call.log',
  description: 'Call to record a phone call with a lead that already happened: who made it, when and how long, with an optional note. It is context for the assistant; nothing is scheduled and the lead stage does not move.',
  input: withRefPair(z.object({
    lead_id: z.uuid(),
    started_at: z.iso.datetime({ offset: true }),
    duration_seconds: z.int().min(1).max(86400).optional(),
    direction: z.enum(['inbound', 'outbound']),
    performed_by: z.string().trim().min(1).max(120).optional(),
    note: z.string().trim().min(1).max(2000).optional(),
    ref_source: RefSource.optional(),
    ref_id: RefId.optional(),
    metadata: MetadataPatch.optional(),
  })),
  output: z.object({ activity_id: z.uuid(), created: z.boolean() }),
} as const;

export const VisitOutcome = z.enum(['held', 'no_show']);

export const appointmentOutcome = {
  name: 'appointment.outcome',
  description: 'Call to record how a started visit ended. Allowed for api_key or operator only, on a scheduled visit whose start has passed; a no_show resumes the assistant for a handoff lead.',
  input: z.object({
    activity_id: z.uuid(),
    outcome: VisitOutcome,
  }),
  output: z.object({
    activity_id: z.uuid(),
    outcome: VisitOutcome,
  }),
} as const;
