import { z } from 'zod';
import { Metadata, MeetingMode, RefId, RefSource, withRefPair } from '../common.ts';
import { VisitOutcome } from '../commands/activity.ts';
import { CalendarName } from '../commands/assistant-config.ts';

export const ActivityStatus = z.enum(['scheduled', 'done', 'cancelled']);

export const appointmentList = {
  name: 'appointment.list',
  description: 'Call to browse appointments and busy time, optionally overlapping a time range and filtered by status, lead, property or host ref pair. Oldest start first with a cursor; metadata only when requested.',
  input: withRefPair(z.object({
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
    status: ActivityStatus.optional(),
    lead_id: z.uuid().optional(),
    property_id: z.uuid().optional(),
    calendar: CalendarName.optional(),
    ref_source: RefSource.optional(),
    ref_id: RefId.optional(),
    include_metadata: z.boolean().optional(),
    cursor: z.string().max(1000).optional(),
    limit: z.number().int().min(1).max(100).default(50),
  })),
  output: z.object({
    items: z.array(z.object({
      activity_id: z.uuid(),
      lead_id: z.uuid().nullable(),
      lead_name: z.string().nullable(),
      property_id: z.uuid().nullable(),
      property_name: z.string().nullable(),
      status: ActivityStatus,
      outcome: VisitOutcome.nullable(),
      starts_at: z.iso.datetime(),
      ends_at: z.iso.datetime().nullable(),
      note: z.string().nullable(),
      mode: MeetingMode,
      meeting_url: z.string().nullable(),
      calendar: z.string().nullable(),
      ref_source: z.string().nullable(),
      ref_id: z.string().nullable(),
      metadata: Metadata.optional(),
      created_at: z.iso.datetime(),
      updated_at: z.iso.datetime(),
    })),
    next_cursor: z.string().nullable(),
  }),
} as const;
