import { z } from 'zod';

/** `start` and `end` are minutes from midnight, as stored by availability.set. */
export const availabilityList = {
  name: 'availability.list',
  input: z.object({
    user_id: z.uuid().optional(),
  }),
  output: z.object({
    items: z.array(z.object({
      user_id: z.uuid(),
      weekday: z.int().min(0).max(6),
      start: z.int().min(0).max(1440),
      end: z.int().min(0).max(1440),
      timezone: z.string(),
    })),
  }),
} as const;
