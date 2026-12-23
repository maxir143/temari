import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { withAccount, type Tx } from '../db/scope.ts';
import { leadMerges } from '../db/schema.ts';

/** Maps a lead id through `lead_merges` for one account; a chain is flattened to the survivor. */
export async function resolveLeadId(
  executor: Db | Tx,
  accountId: string,
  leadId: string,
): Promise<string> {
  let current = leadId;
  const seen = new Set<string>();
  while (!seen.has(current)) {
    seen.add(current);
    const [row] = await executor
      .select({ leadId: leadMerges.leadId })
      .from(leadMerges)
      .where(and(
        eq(leadMerges.accountId, accountId),
        eq(leadMerges.mergedLeadId, current),
      ))
      .limit(1);
    if (!row) return current;
    current = row.leadId;
  }
  return current;
}

/** Account-scoped resolver for worker triggers, which read outside a command transaction. */
export async function resolveLeadIdForAccount(
  db: Db,
  accountId: string,
  leadId: string,
): Promise<string> {
  return withAccount(db, accountId, (tx) => resolveLeadId(tx, accountId, leadId));
}

/** Resolves the top-level `lead_id` of any parsed command or query input. */
export async function resolveLeadInput(
  tx: Tx,
  accountId: string | null,
  input: unknown,
): Promise<unknown> {
  if (!accountId || input === null || typeof input !== 'object' || Array.isArray(input)) {
    return input;
  }
  const record = input as Record<string, unknown>;
  const leadId = record.lead_id;
  if (typeof leadId !== 'string') return input;
  const resolved = await resolveLeadId(tx, accountId, leadId);
  return resolved === leadId ? input : { ...record, lead_id: resolved };
}
