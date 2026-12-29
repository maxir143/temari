import { and, asc, eq, isNull } from 'drizzle-orm';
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

/** Encrypted signing secrets of the account's live, active subscriptions; the worker decrypts. */
export async function loadWebhookSigningSecrets(db: Db, accountId: string): Promise<string[]> {
  return withAccount(db, accountId, async (tx) => {
    const rows = await tx
      .select({ secretCiphertext: webhookSubscriptions.secretCiphertext })
      .from(webhookSubscriptions)
      .where(and(
        eq(webhookSubscriptions.accountId, accountId),
        eq(webhookSubscriptions.status, 'active'),
        isNull(webhookSubscriptions.deletedAt),
      ))
      .orderBy(asc(webhookSubscriptions.createdAt));
    return rows.map((row) => row.secretCiphertext);
  });
}
