import { leadImportCsv } from '@temari/contracts';
import { and, asc, eq } from 'drizzle-orm';
import { chunks } from '../db/chunks.ts';
import { connections, inboundRecords } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { sha256Hex } from '../identity.ts';
import { newId } from '../ids.ts';
import { parseCsv } from '../ingestion/csv-parse.ts';
import type { CommandContext, EmittedEvent, Handler, Tx } from '../pipeline.ts';

const INSERT_CHUNK = 500;

async function csvConnectionId(tx: Tx, accountId: string): Promise<string> {
  const id = newId();
  // external_ref pins one secretless CSV connection per account under the existing unique key.
  await tx.insert(connections).values({
    id,
    accountId,
    source: 'csv',
    name: 'CSV',
    externalRef: accountId,
    secretHash: null,
  }).onConflictDoNothing({
    target: [connections.source, connections.externalRef],
  });
  const [connection] = await tx
    .select({ id: connections.id })
    .from(connections)
    .where(and(
      eq(connections.accountId, accountId),
      eq(connections.source, 'csv'),
    ))
    .orderBy(asc(connections.createdAt))
    .limit(1);
  if (!connection) throw new CommandError('invalid_input', 'CSV connection unavailable');
  return connection.id;
}

export const leadImportCsvHandler: Handler = async (tx: Tx, input, ctx: CommandContext) => {
  const parsed = leadImportCsv.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  let csv: ReturnType<typeof parseCsv>;
  try {
    csv = parseCsv(parsed.csv);
  } catch (error) {
    throw new CommandError('invalid_input', error instanceof Error ? error.message : 'invalid CSV');
  }

  const { mapping } = parsed;
  const headers = new Set(csv.headers);
  for (const header of [
    mapping.name,
    mapping.first_name,
    mapping.last_name,
    ...mapping.phones,
    ...mapping.emails,
    ...mapping.attributes,
  ]) {
    if (header !== undefined && !headers.has(header)) {
      throw new CommandError('invalid_input', `Unknown CSV header: ${header}`);
    }
  }

  const connectionId = await csvConnectionId(tx, ctx.accountId);
  const candidates = csv.rows.map((row) => ({
    id: newId(),
    accountId: ctx.accountId!,
    connectionId,
    source: 'csv',
    dedupKey: sha256Hex(JSON.stringify({ row, mapping })),
    payload: { row, mapping },
  }));

  const insertedIds: string[] = [];
  for (const batch of chunks(candidates, INSERT_CHUNK)) {
    const inserted = await tx.insert(inboundRecords).values(batch)
      .onConflictDoNothing({
        target: [inboundRecords.connectionId, inboundRecords.dedupKey],
      })
      .returning({ id: inboundRecords.id });
    insertedIds.push(...inserted.map((row) => row.id));
  }

  const events: EmittedEvent[] = insertedIds.map((id) => ({
    type: 'temari.inbound.received.v1',
    accountId: ctx.accountId,
    subject: `inbound_record/${id}`,
    data: { inbound_record_id: id, connection_id: connectionId, source: 'csv' },
  }));

  return {
    output: {
      rows: csv.rows.length,
      accepted: insertedIds.length,
      duplicates: csv.rows.length - insertedIds.length,
    },
    events,
  };
};
