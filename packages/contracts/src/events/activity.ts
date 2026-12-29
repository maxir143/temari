import { z } from 'zod';
import { VisitOutcome } from '../commands/activity.ts';
import { CalendarName } from '../commands/assistant-config.ts';
import { MeetingMode } from '../common.ts';

export const appointmentBookedV1 = {
  type: 'temari.appointment.booked.v1',
  label: 'Cita agendada',
  group: 'Citas',
  data: z.object({
    activity_id: z.uuid(),
    lead_id: z.uuid().nullable(),
    property_id: z.uuid().nullable(),
    starts_at: z.iso.datetime({ offset: true }),
    ends_at: z.iso.datetime({ offset: true }),
    ref_source: z.string().nullable(),
    ref_id: z.string().nullable(),
    mode: MeetingMode.optional(),
    meeting_url: z.string().nullable().optional(),
    calendar: CalendarName.nullable().optional(),
  }),
} as const;


export const appointmentUpdatedV1 = {
  type: 'temari.appointment.updated.v1',
  label: 'Cita actualizada',
  group: 'Citas',
  data: z.object({
    activity_id: z.uuid(),
    lead_id: z.uuid().nullable(),
    property_id: z.uuid().nullable(),
    starts_at: z.iso.datetime({ offset: true }),
    ends_at: z.iso.datetime({ offset: true }),
    previous_starts_at: z.iso.datetime({ offset: true }),
    ref_source: z.string().nullable(),
    ref_id: z.string().nullable(),
    mode: MeetingMode.optional(),
    meeting_url: z.string().nullable().optional(),
    calendar: CalendarName.nullable().optional(),
  }),
} as const;

export const appointmentCancelledV1 = {
  type: 'temari.appointment.cancelled.v1',
  label: 'Cita cancelada',
  group: 'Citas',
  data: z.object({
    activity_id: z.uuid(),
    lead_id: z.uuid().nullable(),
    property_id: z.uuid().nullable(),
    ref_source: z.string().nullable(),
    ref_id: z.string().nullable(),
  }),
} as const;

export const appointmentCompletedV1 = {
  type: 'temari.appointment.completed.v1',
  label: 'Cita completada',
  group: 'Citas',
  data: z.object({
    activity_id: z.uuid(),
    lead_id: z.uuid(),
    property_id: z.uuid().nullable(),
    outcome: VisitOutcome,
    ref_source: z.string().nullable(),
    ref_id: z.string().nullable(),
  }),
} as const;
