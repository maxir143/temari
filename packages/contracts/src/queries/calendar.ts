import { z } from 'zod';

export const calendarList = {
  name: 'calendar.list',
  description: 'Call to list the named calendars with their timezone, visit capacity and weekly slots. The account default calendar is not listed; read it with availability.list.',
  input: z.object({}),
  output: z.object({
    items: z.array(z.object({
      name: z.string(),
      timezone: z.string(),
      visit_capacity: z.int(),
      slots: z.array(z.object({
        weekday: z.int().min(0).max(6),
        start: z.int().min(0).max(1440),
        end: z.int().min(0).max(1440),
      })),
    })),
  }),
} as const;
