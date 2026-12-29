import { and, eq, inArray, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { assistantConfigs, conversations, leads, properties } from '../db/schema.ts';
import { withAccount, type Tx } from '../db/scope.ts';
import { CommandError } from '../errors.ts';

/** What a chat may see of the inventory: agent tags, chat tags and one home (with its units). Empty = everything. */
export type InventoryScope = { agentTags: string[]; chatTags: string[]; propertyId: string | null };

/**
 * The home and its ancestors (at most two levels up, unit -> building -> development),
 * as rows (id, tags). Written against the outer `"properties"` row, like effectivePlaceLateralSql.
 */
function chainSql(): SQL {
  return sql`(
    select "properties".id as id, "properties".tags as tags
    union all
    select anc1.id, anc1.tags from properties anc1
    where anc1.id = "properties".parent_id and anc1.account_id = "properties".account_id
    union all
    select anc2.id, anc2.tags from properties anc1
    join properties anc2 on anc2.id = anc1.parent_id and anc2.account_id = "properties".account_id
    where anc1.id = "properties".parent_id and anc1.account_id = "properties".account_id
  ) as chain`;
}

/** An absent or empty scope limits nothing: every caller asks this one question. */
export function inventoryScopeIsEmpty(scope: InventoryScope | undefined): boolean {
  return !scope || (scope.agentTags.length === 0 && scope.chatTags.length === 0 && scope.propertyId === null);
}

/**
 * The one scope predicate for a home row of `properties` (unaliased in the query). Effective tags
 * are the home's own plus its ancestors'. Returns `true` when the scope is absent or empty.
 */
export function inventoryScopeSql(scope: InventoryScope | undefined): SQL {
  if (!scope) return sql`true`;
  const conditions: SQL[] = [];
  const textArray = (values: string[]) =>
    sql`array[${sql.join(values.map((value) => sql`${value}`), sql`, `)}]::text[]`;
  if (scope.agentTags.length > 0) {
    conditions.push(sql`exists (select 1 from ${chainSql()} where chain.tags && ${textArray(scope.agentTags)})`);
  }
  if (scope.chatTags.length > 0) {
    conditions.push(sql`exists (select 1 from ${chainSql()} where chain.tags && ${textArray(scope.chatTags)})`);
  }
  if (scope.propertyId !== null) {
    conditions.push(sql`exists (select 1 from ${chainSql()} where chain.id = ${scope.propertyId}::uuid)`);
  }
  return conditions.length === 0 ? sql`true` : sql.join(conditions, sql` and `);
}

/** The scope of a lead's chat: the pinned agent's inventory tags and the lead's own scope. */
export async function loadInventoryScope(tx: Tx, accountId: string, leadId: string): Promise<InventoryScope> {
  const [row] = await tx.select({
    agentTags: assistantConfigs.inventoryTags,
    chatTags: leads.scopeTags,
    propertyId: leads.scopePropertyId,
  }).from(leads)
    .leftJoin(conversations, and(
      eq(conversations.accountId, accountId),
      eq(conversations.leadId, leads.id),
    ))
    .leftJoin(assistantConfigs, eq(assistantConfigs.id, conversations.assistantConfigId))
    .where(and(eq(leads.accountId, accountId), eq(leads.id, leadId)))
    .limit(1);
  if (!row) throw new CommandError('not_found', 'lead_not_found');
  return {
    agentTags: row.agentTags ?? [],
    chatTags: row.chatTags,
    propertyId: row.propertyId,
  };
}

/** The lead's scope, read in its own account transaction. */
export async function loadLeadInventoryScope(db: Db, accountId: string, leadId: string): Promise<InventoryScope> {
  return withAccount(db, accountId, (tx) => loadInventoryScope(tx, accountId, leadId));
}

/** The ids among `ids` that are homes of the account inside the scope; a home outside it is never returned. */
export async function inScopeHomeIds(
  db: Db, accountId: string, ids: readonly string[], scope?: InventoryScope,
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  return withAccount(db, accountId, async (tx) => {
    const rows = await tx.select({ id: properties.id }).from(properties)
      .where(and(
        eq(properties.accountId, accountId),
        inArray(properties.id, [...ids]),
        inventoryScopeSql(scope),
      ));
    return new Set(rows.map((row) => row.id));
  });
}
