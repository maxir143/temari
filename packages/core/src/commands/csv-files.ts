import {
  csvFileRetag,
  csvFileRetry,
  csvFileSettle,
  csvFileStart,
  csvFileUpload,
  csvTransformPreview,
  type CsvFileStatus,
  type CsvMapping,
  type CsvTarget,
} from '@temari/contracts';
import { and, asc, eq, inArray, ne } from 'drizzle-orm';
import { chunks } from '../db/chunks.ts';
import { csvFiles, csvMappings, inboundRecords } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import { columnsHash } from '../ingestion/csv-parse.ts';
import { csvRowPayload } from '../ingestion/csv-files.ts';
import {
  applyMapping,
  mappingColumnErrors,
  unmappedHeaders,
} from '../ingestion/transforms.ts';
import { canonicalHash } from '../serialization.ts';
import type { CommandContext, EmittedEvent, Handler, Tx } from '../pipeline.ts';
import {
  checkMapping,
  csvConnectionId,
  parseOrThrow,
  requirePropertyScope,
} from './csv-import.ts';

const INSERT_CHUNK = 500;

type CsvFileRow = typeof csvFiles.$inferSelect;

function requireProperty(ctx: CommandContext, category: CsvTarget): void {
  if (category === 'property') requirePropertyScope(ctx);
}

async function findTemplate(
  tx: Tx,
  accountId: string,
  category: CsvTarget,
  hash: string,
): Promise<typeof csvMappings.$inferSelect | null> {
  const [template] = await tx
    .select()
    .from(csvMappings)
    .where(and(
      eq(csvMappings.accountId, accountId),
      eq(csvMappings.target, category),
      eq(csvMappings.columnsHash, hash),
    ))
    .limit(1);
  return template ?? null;
}

async function loadFile(tx: Tx, accountId: string, fileId: string): Promise<CsvFileRow> {
  const [file] = await tx
    .select()
    .from(csvFiles)
    .where(and(eq(csvFiles.id, fileId), eq(csvFiles.accountId, accountId)))
    .limit(1)
    .for('update');
  if (!file) throw new CommandError('not_found', 'csv_file_not_found');
  return file;
}

function loadEvent(accountId: string, fileId: string): EmittedEvent {
  return {
    type: 'temari.csv.file_load.v1',
    accountId,
    subject: `csv_file/${fileId}`,
    data: { file_id: fileId },
  };
}

/** Attach a mapping to the file's column hash so the worker can load it. */
async function saveTemplate(
  tx: Tx,
  accountId: string,
  file: CsvFileRow,
  mapping: CsvMapping,
): Promise<void> {
  const category = file.category as CsvTarget;
  const existing = await findTemplate(tx, accountId, category, file.columnsHash);
  if (existing) {
    await tx.update(csvMappings)
      .set({ mapping, updatedAt: new Date() })
      .where(eq(csvMappings.id, existing.id));
    return;
  }
  const [sameName] = await tx
    .select({ id: csvMappings.id })
    .from(csvMappings)
    .where(and(
      eq(csvMappings.accountId, accountId),
      eq(csvMappings.target, category),
      eq(csvMappings.name, file.name),
    ))
    .limit(1);
  await tx.insert(csvMappings).values({
    id: newId(),
    accountId,
    target: category,
    name: sameName ? `${file.name} (${file.columnsHash.slice(0, 8)})` : file.name,
    mapping,
    columnsHash: file.columnsHash,
    proven: false,
  });
}

async function resolveMapping(
  tx: Tx,
  accountId: string,
  file: CsvFileRow,
  input: { template_id?: string; mapping?: CsvMapping },
): Promise<CsvMapping> {
  const category = file.category as CsvTarget;
  if (input.mapping) {
    checkMapping(input.mapping, category);
    return input.mapping;
  }
  const [template] = await tx
    .select()
    .from(csvMappings)
    .where(and(
      eq(csvMappings.id, input.template_id!),
      eq(csvMappings.accountId, accountId),
    ))
    .limit(1);
  if (!template) throw new CommandError('not_found', 'mapping_not_found');
  if (template.target !== category) {
    throw new CommandError('invalid_input', 'template targets another category');
  }
  checkMapping(template.mapping, category);
  return template.mapping;
}

function statusAfterLoad(loaded: number, failed: number, pending: number): CsvFileStatus {
  if (pending > 0) return 'loading';
  if (failed === 0) return 'loaded';
  return loaded === 0 ? 'failed' : 'partial';
}

export const csvFileUploadHandler: Handler = async (tx, input, ctx) => {
  const parsed = csvFileUpload.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  requireProperty(ctx, parsed.category);

  const csv = parseOrThrow(parsed.csv);
  const hash = columnsHash(csv.headers);
  const template = await findTemplate(tx, ctx.accountId, parsed.category, hash);
  const fileId = newId();

  await tx.insert(csvFiles).values({
    id: fileId,
    accountId: ctx.accountId,
    name: parsed.name,
    category: parsed.category,
    columnsHash: hash,
    rowCount: csv.rows.length,
    status: template ? 'loading' : 'pending_mapping',
  });

  const connectionId = await csvConnectionId(tx, ctx.accountId);
  const candidates = csv.rows.map((row, index) => ({
    id: newId(),
    accountId: ctx.accountId!,
    connectionId,
    csvFileId: fileId,
    source: 'csv',
    // Stable across a remap: the same category and row never load twice.
    dedupKey: canonicalHash({ category: parsed.category, row }),
    loadState: 'pending',
    payload: { row, row_index: index + 1 },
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

  const rowCount = insertedIds.length;
  if (rowCount !== csv.rows.length || !template) {
    await tx.update(csvFiles).set({
      rowCount,
      status: rowCount === 0 ? 'loaded' : template ? 'loading' : 'pending_mapping',
      updatedAt: new Date(),
    }).where(eq(csvFiles.id, fileId));
  }

  return {
    output: {
      file_id: fileId,
      row_count: rowCount,
      columns_hash: hash,
      suggested_template: template
        ? { template_id: template.id, name: template.name, mapping: template.mapping }
        : null,
    },
    events: template && rowCount > 0 ? [loadEvent(ctx.accountId, fileId)] : [],
  };
};

export const csvFileRetagHandler: Handler = async (tx, input, ctx) => {
  const parsed = csvFileRetag.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  requireProperty(ctx, parsed.category);

  const file = await loadFile(tx, ctx.accountId, parsed.file_id);
  await tx.update(inboundRecords)
    .set({
      status: 'received',
      transformed: null,
      reason: null,
      blockedPhase: null,
      loadState: 'pending',
      loadErrors: null,
      updatedAt: new Date(),
    })
    .where(and(
      eq(inboundRecords.csvFileId, file.id),
      inArray(inboundRecords.loadState, ['pending', 'failed']),
    ));

  const template = await findTemplate(tx, ctx.accountId, parsed.category, file.columnsHash);
  const status: CsvFileStatus = template ? 'loading' : 'pending_mapping';
  await tx.update(csvFiles)
    .set({ category: parsed.category, status, updatedAt: new Date() })
    .where(eq(csvFiles.id, file.id));

  return {
    output: { file_id: file.id, status },
    events: template ? [loadEvent(ctx.accountId, file.id)] : [],
  };
};

export const csvFileStartHandler: Handler = async (tx, input, ctx) => {
  const parsed = csvFileStart.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const file = await loadFile(tx, ctx.accountId, parsed.file_id);
  requireProperty(ctx, file.category as CsvTarget);
  if (parsed.mapping) {
    checkMapping(parsed.mapping, file.category as CsvTarget);
    await saveTemplate(tx, ctx.accountId, file, parsed.mapping);
  } else {
    await resolveMapping(tx, ctx.accountId, file, parsed);
  }

  await tx.update(csvFiles)
    .set({ status: 'loading', updatedAt: new Date() })
    .where(eq(csvFiles.id, file.id));

  return {
    output: { file_id: file.id, status: 'loading' as const },
    events: [loadEvent(ctx.accountId, file.id)],
  };
};

export const csvFileRetryHandler: Handler = async (tx, input, ctx) => {
  const parsed = csvFileRetry.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const file = await loadFile(tx, ctx.accountId, parsed.file_id);
  requireProperty(ctx, file.category as CsvTarget);
  const template = await findTemplate(tx, ctx.accountId, file.category as CsvTarget, file.columnsHash);
  if (!template) throw new CommandError('invalid_input', 'file has no mapping template');

  const reset = parsed.scope === 'failed'
    ? inArray(inboundRecords.loadState, ['failed'])
    : ne(inboundRecords.loadState, 'loaded');
  await tx.update(inboundRecords)
    .set({
      status: 'received',
      transformed: null,
      reason: null,
      blockedPhase: null,
      loadState: 'pending',
      loadErrors: null,
      updatedAt: new Date(),
    })
    .where(and(eq(inboundRecords.csvFileId, file.id), reset));

  await tx.update(csvFiles)
    .set({ status: 'loading', updatedAt: new Date() })
    .where(eq(csvFiles.id, file.id));

  return {
    output: { file_id: file.id, status: 'loading' as const },
    events: [loadEvent(ctx.accountId, file.id)],
  };
};

/** mulberry32: tiny seeded PRNG so the same seed and offset sample the same rows. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function seededShuffle(length: number, seed: number): number[] {
  const random = mulberry32(seed);
  const order = Array.from({ length }, (_, index) => index);
  for (let index = length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    [order[index], order[swap]] = [order[swap]!, order[index]!];
  }
  return order;
}

export const csvTransformPreviewHandler: Handler = async (tx, input, ctx) => {
  const parsed = csvTransformPreview.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const file = await loadFile(tx, ctx.accountId, parsed.file_id);
  const mapping = await resolveMapping(tx, ctx.accountId, file, parsed);

  const stored = await tx
    .select({ payload: inboundRecords.payload })
    .from(inboundRecords)
    .where(eq(inboundRecords.csvFileId, file.id))
    .orderBy(asc(inboundRecords.id));

  const rows = stored.map((row) => csvRowPayload(row.payload));
  const headers = rows[0] ? Object.keys(rows[0].row) : [];
  const window = seededShuffle(rows.length, parsed.seed)
    .slice(parsed.offset, parsed.offset + parsed.size);

  return {
    output: {
      total: rows.length,
      rows: window.map((index) => {
        const row = rows[index]!;
        const mapped = applyMapping(row.row, mapping, file.category as CsvTarget, {
          trace: parsed.trace,
        });
        return {
          row_index: row.row_index,
          values: mapped.values,
          errors: mapped.errors,
          trace: mapped.trace,
        };
      }),
      unmapped: unmappedHeaders(mapping, headers),
      column_errors: mappingColumnErrors(mapping, headers),
    },
    events: [],
  };
};

export const csvFileSettleHandler: Handler = async (tx, input, ctx) => {
  const parsed = csvFileSettle.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const file = await loadFile(tx, ctx.accountId, parsed.file_id);
  const states = await tx
    .select({ loadState: inboundRecords.loadState })
    .from(inboundRecords)
    .where(eq(inboundRecords.csvFileId, file.id));

  let loaded = 0;
  let failed = 0;
  for (const state of states) {
    if (state.loadState === 'loaded') loaded += 1;
    else if (state.loadState === 'failed') failed += 1;
  }
  const pending = states.length - loaded - failed;

  // A run with at least one loaded row proves the template for this hash.
  if (loaded > 0) {
    await tx.update(csvMappings)
      .set({ proven: true })
      .where(and(
        eq(csvMappings.accountId, ctx.accountId),
        eq(csvMappings.target, file.category),
        eq(csvMappings.columnsHash, file.columnsHash),
      ));
  }

  const status = statusAfterLoad(loaded, failed, pending);
  await tx.update(csvFiles)
    .set({
      loadedCount: loaded,
      failedCount: failed,
      status,
      updatedAt: new Date(),
    })
    .where(eq(csvFiles.id, file.id));

  const more = pending > 0 && file.status === 'loading';
  return {
    output: { status, loaded_count: loaded, failed_count: failed },
    events: more ? [loadEvent(ctx.accountId, file.id)] : [],
  };
};
