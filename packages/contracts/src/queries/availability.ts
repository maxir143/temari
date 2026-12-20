import { z } from 'zod';

/** `start` and `end` are minutes from midnight, as stored by availability.set. */
export const availabilityList = {
  name: 'availability.list',
  description: 'Call to inspect the account\'s weekly availability before booking a visit. Windows are sorted by weekday and start; start and end are minutes from midnight.',
  input: z.object({}),
  output: z.object({
    items: z.array(z.object({
      weekday: z.int().min(0).max(6),
      start: z.int().min(0).max(1440),
      end: z.int().min(0).max(1440),
      timezone: z.string(),
    })),
  }),
} as const;
