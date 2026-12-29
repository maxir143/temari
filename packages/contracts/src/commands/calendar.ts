import { z } from 'zod';
import { CalendarName } from './assistant-config.ts';
import { availabilitySlot } from './activity.ts';

export const calendarSet = {
  name: 'calendar.set',
  description: 'Call to create or fully replace a named calendar: its timezone, visit capacity and weekly slots, checked like availability.set. An assistant config picks one by name; at most 20 calendars per account.',
  input: z.object({
    name: CalendarName,
    timezone: z.string().min(1),
    visit_capacity: z.int().min(1).max(50).default(1),
    slots: z.array(availabilitySlot).max(50),
  }),
  output: z.object({ calendar_id: z.uuid(), slots: z.int() }),
} as const;

export const calendarDelete = {
  name: 'calendar.delete',
  description: 'Call to delete a named calendar and its slots. Refused with conflict while an assistant config uses it or a scheduled future appointment sits on it.',
  input: z.object({ name: CalendarName }),
  output: z.object({ name: CalendarName }),
} as const;
