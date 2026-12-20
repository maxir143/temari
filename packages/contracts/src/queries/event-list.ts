import { z } from 'zod';

/** Public event types offered to webhook subscriptions, derived from the event catalog. */
export const eventList = {
  name: 'event.list',
  description: 'Call to pick public event types when creating a webhook subscription. Groups and labels come from the event catalog; internal event types are excluded.',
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
