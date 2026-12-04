import { leadImportCsv } from '@temari/contracts';
import { and, asc, eq } from 'drizzle-orm';
import { connections } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { sha256Hex } from '../identity.ts';
import { newId } from '../ids.ts';
import { parseCsv } from '../ingestion/csv-parse.ts';
import type { CommandContext, EmittedEvent, Handler, Tx } from '../pipeline.ts';
import { inboundAcceptHandler } from './inbound-accept.ts';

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
  const events: EmittedEvent[] = [];
  let accepted = 0;
  let duplicates = 0;

  for (const row of csv.rows) {
    const result = await inboundAcceptHandler(tx, {
      connection_id: connectionId,
      payload: { row, mapping },
      dedup_key: sha256Hex(JSON.stringify({ row, mapping })),
    }, ctx);
    const output = result.output as { duplicate: boolean };
    if (output.duplicate) duplicates += 1;
    else accepted += 1;
    events.push(...result.events);
  }

  return {
    output: { rows: csv.rows.length, accepted, duplicates },
    events,
  };
};
