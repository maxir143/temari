import { and, eq, isNull } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { webhookSubscriptions } from '../db/schema.ts';
import { withAccount } from '../db/scope.ts';

export type WebhookDeliverySubscription = {
  id: string;
  accountId: string;
  url: string;
  eventTypes: string[];
  secretCiphertext: string;
  status: string;
};

/** Account-scoped fetch for one delivery attempt; null covers missing and soft-deleted rows. */
export async function loadWebhookSubscriptionForDelivery(
  db: Db,
  accountId: string,
  subscriptionId: string,
): Promise<WebhookDeliverySubscription | null> {
  return withAccount(db, accountId, async (tx) => {
    const [row] = await tx
      .select({
        id: webhookSubscriptions.id,
        accountId: webhookSubscriptions.accountId,
        url: webhookSubscriptions.url,
        eventTypes: webhookSubscriptions.eventTypes,
        secretCiphertext: webhookSubscriptions.secretCiphertext,
        status: webhookSubscriptions.status,
      })
      .from(webhookSubscriptions)
      .where(and(
        eq(webhookSubscriptions.id, subscriptionId),
        eq(webhookSubscriptions.accountId, accountId),
        isNull(webhookSubscriptions.deletedAt),
      ))
      .limit(1);
    return row ?? null;
  });
}
