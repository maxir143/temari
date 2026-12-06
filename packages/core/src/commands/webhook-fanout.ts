import {
  events,
  isInternalEvent,
  webhookDeliveryRequestedV1,
  webhookFanout,
  type EventType,
} from '@temari/contracts';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { webhookSubscriptions } from '../db/schema.ts';
import type { Handler } from '../pipeline.ts';

/** One command, one transaction: either all delivery events are appended or none. */
export const webhookFanoutHandler: Handler = async (tx, input) => {
  const { event } = webhookFanout.input.parse(input);
  // Internal events (including our own delivery_requested) are never subscribable.
  if (!Object.hasOwn(events, event.type) || isInternalEvent(event.type as EventType)) {
    return { output: { deliveries: 0 }, events: [] };
  }
  const accountId = /^temari\/accounts\/([^/]+)$/.exec(event.source)?.[1];
  if (!accountId) return { output: { deliveries: 0 }, events: [] };

  const subscriptions = await tx
    .select({ id: webhookSubscriptions.id })
    .from(webhookSubscriptions)
    .where(and(
      eq(webhookSubscriptions.accountId, accountId),
      eq(webhookSubscriptions.status, 'active'),
      isNull(webhookSubscriptions.deletedAt),
      sql`${webhookSubscriptions.eventTypes} @> ARRAY[${event.type}]::text[]`,
    ));

  return {
    output: { deliveries: subscriptions.length },
    events: subscriptions.map((subscription) => ({
      type: webhookDeliveryRequestedV1.type,
      accountId,
      subject: `webhook_subscription/${subscription.id}`,
      data: { subscription_id: subscription.id, event },
      // One failing endpoint pauses only its own deliveries, not every webhook.
      lane: `webhook:${subscription.id}`,
    })),
  };
};
