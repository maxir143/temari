import { z } from 'zod';
import { MetadataPatch, RefId, RefSource, withRefPair } from '../common.ts';

const availabilitySlot = z.object({
  weekday: z.int().min(0).max(6),
  start_minute: z.int().min(0).max(1440),
  end_minute: z.int().min(0).max(1440),
});

export const availabilitySet = {
  name: 'availability.set',
  input: z.object({
    user_id: z.uuid(),
    timezone: z.string().min(1),
    slots: z.array(availabilitySlot).max(50),
  }),
  output: z.object({ user_id: z.uuid(), slots: z.int() }),
} as const;

export const appointmentBook = {
  name: 'appointment.book',
  input: withRefPair(z.object({
    lead_id: z.uuid(),
    user_id: z.uuid(),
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
  input: z.object({
    activity_id: z.uuid(),
    reason: z.string().max(500).optional(),
  }),
  output: z.object({ activity_id: z.uuid() }),
} as const;

export const VisitOutcome = z.enum(['held', 'no_show']);

export const appointmentOutcome = {
  name: 'appointment.outcome',
  input: z.object({
    activity_id: z.uuid(),
    outcome: VisitOutcome,
  }),
  output: z.object({
    activity_id: z.uuid(),
    outcome: VisitOutcome,
  }),
} as const;
