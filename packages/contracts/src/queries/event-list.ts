import { z } from 'zod';

/** Public event types offered to webhook subscriptions, derived from the event catalog. */
export const eventList = {
  name: 'event.list',
  input: z.object({}),
  output: z.object({
    groups: z.array(z.object({
      label: z.string(),
      events: z.array(z.object({
        value: z.string(),
        label: z.string(),
      })),
    })),
  }),
} as const;
