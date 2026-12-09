import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { inboundRecords } from '../db/schema.ts';
import { withAccount } from '../db/scope.ts';

export type InboundRecord = typeof inboundRecords.$inferSelect;

/** Read a raw record under the tenant scope; the worker must not see other accounts' payloads. */
export async function loadInboundRecord(
  db: Db,
  accountId: string,
  inboundRecordId: string,
): Promise<InboundRecord | null> {
  return withAccount(db, accountId, async (tx) => {
    const [record] = await tx
      .select()
      .from(inboundRecords)
      .where(and(
        eq(inboundRecords.id, inboundRecordId),
        eq(inboundRecords.accountId, accountId),
      ))
      .limit(1);
    return record ?? null;
  });
}
