import type { CsvMapping, CsvTarget } from '@temari/contracts';
import { and, asc, eq } from 'drizzle-orm';
import { connections } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import { parseCsv, type ParsedCsv } from '../ingestion/csv-parse.ts';
import { invalidChains, unknownTargets } from '../ingestion/transforms.ts';
import type { CommandContext, Tx } from '../pipeline.ts';

// Shared by every csv_file.* handler: the v1 csv.import handlers are gone, these are not.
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
  const chains = invalidChains(mapping);
  if (chains.length > 0) {
    throw new CommandError('invalid_input', `Invalid transform chain: ${chains.join(', ')}`);
  }
}

export function requirePropertyScope(ctx: CommandContext): void {
  // A property import needs the inventory right; leads are the default scope.
  if (!ctx.scopes?.includes('properties:write')) throw new CommandError('forbidden');
}
