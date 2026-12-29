import type { PROPERTY_USES } from '@temari/contracts';
import { and, count, eq, isNotNull } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { properties } from '../db/schema.ts';
import { withAccount } from '../db/scope.ts';
import { inventoryScopeSql, type InventoryScope } from '../inventory/scope.ts';

/**
 * The use most active homes of the account have, or null when no active home has a use or the top
 * two uses tie. It orders an empty search; it never hides a use the account sells.
 */
export type UseCount = { use: string | null; homes: number };

/** The use with the most homes, or null when none has a use or the top two tie. Shared with the hint fallback. */
export function topUse(counts: readonly UseCount[]): (typeof PROPERTY_USES)[number] | null {
  const [top, next] = [...counts].sort((a, b) => b.homes - a.homes);
  if (top === undefined || top.use === null) return null;
  // The use column is text; its check constraint limits it to PROPERTY_USES.
  return next !== undefined && next.homes === top.homes ? null : top.use as (typeof PROPERTY_USES)[number];
}

export async function mainUseOfAccount(
  db: Db,
  accountId: string,
  scope?: InventoryScope,
): Promise<(typeof PROPERTY_USES)[number] | null> {
  return withAccount(db, accountId, async (tx) => {
    const rows = await tx.select({ use: properties.use, homes: count() })
      .from(properties)
      .where(and(
        eq(properties.accountId, accountId),
        eq(properties.active, true),
        isNotNull(properties.use),
        inventoryScopeSql(scope),
      ))
      .groupBy(properties.use);
    return topUse(rows);
  });
}
