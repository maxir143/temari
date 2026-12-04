import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { webhookSubscriptions } from '../db/schema.ts';
import { withAccount } from '../db/scope.ts';

/** Cheap account-scoped probe: skip fan-out entirely when no subscription matches. */
export async function hasActiveWebhookSubscription(
  db: Db,
  accountId: string,
  eventType: string,
): Promise<boolean> {
  return withAccount(db, accountId, async (tx) => {
    const [row] = await tx
      .select({ one: sql<number>`1` })
      .from(webhookSubscriptions)
      .where(and(
        eq(webhookSubscriptions.accountId, accountId),
        eq(webhookSubscriptions.status, 'active'),
        isNull(webhookSubscriptions.deletedAt),
        sql`${webhookSubscriptions.eventTypes} @> ARRAY[${eventType}]::text[]`,
      ))
      .limit(1);
    return Boolean(row);
  });
}
