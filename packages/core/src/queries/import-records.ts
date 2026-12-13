import { importRecords } from '@temari/contracts';
import { and, desc, eq, type SQL } from 'drizzle-orm';
import { inboundRecords } from '../db/schema.ts';
import type { QueryHandler } from './pipeline.ts';

export const importRecordsHandler: QueryHandler = async (tx, input, ctx) => {
  const parsed = importRecords.input.parse(input);
  // Explicit columns only: the raw payload never leaves core.
  const filters: SQL[] = [eq(inboundRecords.accountId, ctx.accountId)];
  if (parsed.connection_id) filters.push(eq(inboundRecords.connectionId, parsed.connection_id));
  if (parsed.status) filters.push(eq(inboundRecords.status, parsed.status));

  const rows = await tx.select({
    id: inboundRecords.id,
    connectionId: inboundRecords.connectionId,
    source: inboundRecords.source,
    dedupKey: inboundRecords.dedupKey,
    status: inboundRecords.status,
    reason: inboundRecords.reason,
    blockedPhase: inboundRecords.blockedPhase,
    leadId: inboundRecords.leadId,
    attempts: inboundRecords.attempts,
    createdAt: inboundRecords.createdAt,
    updatedAt: inboundRecords.updatedAt,
  }).from(inboundRecords)
    .where(and(...filters))
    .orderBy(desc(inboundRecords.updatedAt), desc(inboundRecords.id))
    .limit(parsed.limit);

  return {
    items: rows.map((row) => ({
      id: row.id,
      connection_id: row.connectionId,
      source: row.source,
      dedup_key: row.dedupKey,
      status: row.status,
      reason: row.reason,
      blocked_phase: row.blockedPhase,
      lead_id: row.leadId,
      attempts: row.attempts,
      created_at: row.createdAt.toISOString(),
      updated_at: row.updatedAt.toISOString(),
    })),
  };
};
