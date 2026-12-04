import { z } from 'zod';
import { EventEnvelope } from '../envelope.ts';

/** A subscription receives signed copies of public events. The secret is returned once. */
export const webhookCreate = {
  name: 'webhook.create',
  input: z.object({
    url: z.string().trim().min(1).max(2048),
    event_types: z.array(z.string().min(1)).min(1).max(50)
      .refine((types) => new Set(types).size === types.length, {
        message: 'event types must be unique',
      }),
  }),
  output: z.object({
    webhook_id: z.uuid(),
    secret: z.string(),
  }),
} as const;

export const webhookDelete = {
  name: 'webhook.delete',
  input: z.object({ webhook_id: z.uuid() }),
  output: z.object({ deleted: z.literal(true) }),
} as const;

/** Internal worker command: fan one source event out to the matching subscriptions. */
export const webhookFanout = {
  name: 'webhook.fanout',
  input: z.object({ event: EventEnvelope }),
  output: z.object({ deliveries: z.number().int().min(0) }),
} as const;
