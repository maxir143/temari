import { z } from 'zod';
import { EventEnvelope } from '../envelope.ts';

/** One signed delivery attempt for a subscription. Internal: never subscribable itself. */
export const webhookDeliveryRequestedV1 = {
  type: 'temari.webhook.delivery_requested.v1',
  data: z.object({
    subscription_id: z.uuid(),
    event: EventEnvelope,
  }),
  internal: true,
} as const;
