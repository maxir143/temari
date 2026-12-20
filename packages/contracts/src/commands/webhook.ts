import { z } from 'zod';
import { EventEnvelope } from '../envelope.ts';

/** A subscription receives signed copies of public events. The secret is returned once. */
export const webhookCreate = {
  name: 'webhook.create',
  description: 'Call to subscribe a URL to public event types. The signing secret is returned once and stored only as ciphertext; internal event types cannot be selected and each account can have at most 10 active subscriptions.',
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
  description: 'Call to stop a subscription you no longer use. Disables it and marks it deleted; deliveries already queued are not removed.',
  input: z.object({ webhook_id: z.uuid() }),
  output: z.object({ deleted: z.literal(true) }),
} as const;

/** Internal worker command: fan one source event out to the matching subscriptions. */
export const webhookFanout = {
  name: 'webhook.fanout',
  description: 'Worker-only: matches one source event against active subscriptions and appends their deliveries. Internal and unknown events produce none; each subscription uses its own lane so one failing endpoint cannot pause the rest.',
  input: z.object({ event: EventEnvelope }),
  output: z.object({ deliveries: z.number().int().min(0) }),
} as const;
