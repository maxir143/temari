import { csvImport, csvPreview, type CsvMapping, type CsvTarget } from '@temari/contracts';
import { and, asc, eq } from 'drizzle-orm';
import { chunks } from '../db/chunks.ts';
import { connections, inboundRecords } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { sha256Hex } from '../identity.ts';
import { newId } from '../ids.ts';
import { parseCsv, type ParsedCsv } from '../ingestion/csv-parse.ts';
import {
  applyMapping,
  mappingColumnErrors,
  unknownTargets,
  unmappedHeaders,
} from '../ingestion/transforms.ts';
import type { CommandContext, EmittedEvent, Handler, Tx } from '../pipeline.ts';

const INSERT_CHUNK = 500;
const PREVIEW_ROWS = 20;

// Shared with csv_file.*: one secretless CSV connection per account.
export async function csvConnectionId(tx: Tx, accountId: string): Promise<string> {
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

export function parseOrThrow(text: string): ParsedCsv {
  try {
    return parseCsv(text);
  } catch (error) {
    throw new CommandError('invalid_input', error instanceof Error ? error.message : 'invalid CSV');
  }
}

export function checkMapping(mapping: CsvMapping, target: CsvTarget): void {
  const unknown = unknownTargets(mapping, target);
  if (unknown.length > 0) {
    throw new CommandError('invalid_input', `Unknown target: ${unknown.join(', ')}`);
  }
}

export function requirePropertyScope(ctx: CommandContext): void {
  // csv.import is scoped for leads; a property import needs the inventory right.
  if (!ctx.scopes?.includes('properties:write')) throw new CommandError('forbidden');
}

export const csvPreviewHandler: Handler = async (_tx, input) => {
  const parsed = csvPreview.input.parse(input);
  checkMapping(parsed.mapping, parsed.target);

  const csv = parseOrThrow(parsed.csv);
  const sample = csv.rows.slice(0, PREVIEW_ROWS).map((row, index) => {
    const mapped = applyMapping(row, parsed.mapping, parsed.target, { trace: parsed.trace });
    return { row: index + 1, values: mapped.values, errors: mapped.errors, trace: mapped.trace };
  });

  return {
    output: {
      headers: csv.headers,
      row_count: csv.rows.length,
      sample,
      column_errors: mappingColumnErrors(parsed.mapping, csv.headers),
      unmapped: unmappedHeaders(parsed.mapping, csv.headers),
    },
    events: [],
  };
};

export const csvImportHandler: Handler = async (tx, input, ctx) => {
  const parsed = csvImport.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (parsed.target === 'property') requirePropertyScope(ctx);
  checkMapping(parsed.mapping, parsed.target);

  const csv = parseOrThrow(parsed.csv);
  const accepted = csv.rows.flatMap((row, index) => {
    const mapped = applyMapping(row, parsed.mapping, parsed.target);
    return mapped.errors.length > 0 ? [] : [{ row, rowIndex: index + 1, values: mapped.values }];
  });

  const connectionId = await csvConnectionId(tx, ctx.accountId);
  const candidates = accepted.map(({ row, rowIndex, values }) => ({
    id: newId(),
    accountId: ctx.accountId!,
    connectionId,
    source: 'csv',
    dedupKey: sha256Hex(JSON.stringify({ target: parsed.target, row, mapping: parsed.mapping })),
    // The mapped values travel with the row: the transform engine lives in core, not adapters.
    payload: {
      row,
      row_index: rowIndex,
      target: parsed.target,
      mapping: parsed.mapping,
      values,
    },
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
    lane: `ingest:${connectionId}`,
    data: { inbound_record_id: id, connection_id: connectionId, source: 'csv' },
  }));

  return {
    // A row that maps with errors or duplicates an earlier import is skipped, never fatal.
    output: { imported: insertedIds.length, skipped: csv.rows.length - insertedIds.length },
    events,
  };
};
