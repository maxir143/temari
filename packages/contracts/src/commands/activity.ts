import { z } from 'zod';
import { MeetingMode, MetadataPatch, RefId, RefSource, withRefPair } from '../common.ts';
import { CalendarName } from './assistant-config.ts';

export const availabilitySlot = z.object({
  weekday: z.int().min(0).max(6),
  start_minute: z.int().min(0).max(1440),
  end_minute: z.int().min(0).max(1440),
});

/** Https only, so a meeting link never points at a plain-text or local address. */
export const MeetingUrl = z.url({ protocol: /^https$/ }).max(2000);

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
  description: 'Call to schedule a visit or busy time. Optional lead and property (default the lead anchor); no lead needs force (api_key/operator), which skips notice, availability, capacity and one-visit; a lead visit moves stage.',
  input: withRefPair(z.object({
    lead_id: z.uuid().optional(),
    starts_at: z.iso.datetime({ offset: true }),
    duration_minutes: z.int().min(15).max(240).default(60),
    property_id: z.uuid().nullable().optional(),
    property_ref_source: RefSource.optional(),
    property_ref_id: RefId.optional(),
    force: z.boolean().optional(),
    note: z.string().max(500).optional(),
    calendar: CalendarName.optional(),
    mode: MeetingMode.default('in_person'),
    meeting_url: MeetingUrl.nullable().optional(),
    ref_source: RefSource.optional(),
    ref_id: RefId.optional(),
    metadata: MetadataPatch.optional(),
  })).superRefine((value, ctx) => {
    if ((value.property_ref_source === undefined) !== (value.property_ref_id === undefined)) {
      ctx.addIssue({
        code: 'custom',
        message: 'property_ref_source and property_ref_id must be sent together',
        path: ['property_ref_id'],
      });
    }
    if (
      (value.property_ref_source !== undefined || value.property_ref_id !== undefined)
      && value.property_id !== undefined
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'property_id excludes property_ref_source and property_ref_id',
        path: ['property_id'],
      });
    }
  }),
  output: z.object({
    activity_id: z.uuid(),
    starts_at: z.iso.datetime({ offset: true }),
    ends_at: z.iso.datetime({ offset: true }),
  }),
} as const;


export const appointmentUpdate = {
  name: 'appointment.update',
  description: 'Call to reschedule a scheduled visit or busy time, change its length, property, note or metadata, by activity id or host ref pair. At least one field changes.',
  input: z.object({
    activity_id: z.uuid().optional(),
    ref_source: RefSource.optional(),
    ref_id: RefId.optional(),
    starts_at: z.iso.datetime({ offset: true }).optional(),
    duration_minutes: z.int().min(15).max(240).optional(),
    property_id: z.uuid().nullable().optional(),
    note: z.string().max(500).nullable().optional(),
    mode: MeetingMode.optional(),
    meeting_url: MeetingUrl.nullable().optional(),
    metadata: MetadataPatch.optional(),
    force: z.boolean().optional(),
  }).refine((value) => {
    const hasRef = value.ref_source !== undefined || value.ref_id !== undefined;
    return (value.activity_id !== undefined) !== hasRef
      && (value.ref_source !== undefined) === (value.ref_id !== undefined);
  }, { message: 'exactly one of activity_id or ref_source + ref_id is required' }).refine(
    (value) => value.starts_at !== undefined
      || value.duration_minutes !== undefined
      || value.property_id !== undefined
      || value.note !== undefined
      || value.mode !== undefined
      || value.meeting_url !== undefined
      || value.metadata !== undefined,
    { message: 'at least one change is required' },
  ),
  output: z.object({
    activity_id: z.uuid(),
    starts_at: z.iso.datetime({ offset: true }),
    ends_at: z.iso.datetime({ offset: true }),
  }),
} as const;

export const appointmentCancel = {
  name: 'appointment.cancel',
  description: 'Call to cancel a scheduled visit or busy time, by activity id or by host ref pair (exactly one). Only scheduled appointments are affected, and the lead stage and assistant state stay unchanged.',
  input: z.object({
    activity_id: z.uuid().optional(),
    ref_source: RefSource.optional(),
    ref_id: RefId.optional(),
    reason: z.string().max(500).optional(),
  }).refine((value) => {
    const hasRef = value.ref_source !== undefined || value.ref_id !== undefined;
    return (value.activity_id !== undefined) !== hasRef
      && (value.ref_source !== undefined) === (value.ref_id !== undefined);
  }, { message: 'exactly one of activity_id or ref_source + ref_id is required' }),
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
  description: 'Call to record how a started visit ended. Allowed for api_key or operator only, on a scheduled visit with a lead whose start has passed; a no_show resumes the assistant for a handoff lead.',
  input: z.object({
    activity_id: z.uuid(),
    outcome: VisitOutcome,
  }),
  output: z.object({
    activity_id: z.uuid(),
    outcome: VisitOutcome,
  }),
} as const;
