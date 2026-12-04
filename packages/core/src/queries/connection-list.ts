import { connectionList } from '@temari/contracts';
import { asc, eq } from 'drizzle-orm';
import { connections } from '../db/schema.ts';
import type { QueryHandler } from './pipeline.ts';

export const connectionListHandler: QueryHandler = async (tx, input, ctx) => {
  connectionList.input.parse(input);

  // Explicit columns only: credentials, secret_hash, cursor and lease fields
  // must never reach the settings query.
  const rows = await tx
    .select({
      id: connections.id,
      kind: connections.source,
      status: connections.status,
      label: connections.name,
      externalRef: connections.externalRef,
      createdAt: connections.createdAt,
    })
    .from(connections)
    .where(eq(connections.accountId, ctx.accountId))
    .orderBy(asc(connections.createdAt), asc(connections.id));

  return {
    items: rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      status: row.status,
      label: row.label,
      external_ref_display: row.externalRef,
      ...(row.kind === 'google_ads'
        ? { webhook_path: `/v1/inbound/google_ads/${row.id}` }
        : {}),
      created_at: row.createdAt.toISOString(),
    })),
  };
};
