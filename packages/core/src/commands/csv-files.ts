import {
  CSV_REQUIRED_GROUPS,
  csvFileRetag,
  csvFileRetry,
  csvFileSettle,
  csvFileSetStrategy,
  csvFileStart,
  csvFileTest,
  csvFileUpload,
  csvRowRefusals,
  csvTransformPreview,
  suggestCsvMapping,
  type CsvFileStatus,
  type CsvFileTestSummary,
  type CsvMapping,
  type CsvTarget,
} from '@temari/contracts';
import { and, asc, eq, inArray, ne } from 'drizzle-orm';
import { chunks } from '../db/chunks.ts';
import { accounts, csvFiles, csvMappings, inboundRecords, leadContacts } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import { normalizeEmail, normalizePhone } from '../leads/normalize.ts';
import { columnsHash, parseCsv, type CsvDelimiter } from '../ingestion/csv-parse.ts';
import { csvRowPayload, type CsvRowPayload } from '../ingestion/csv-files.ts';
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
  requirePropertyScope,
} from './csv-import.ts';

const INSERT_CHUNK = 500;
const TEST_ROWS = 100;
const DUPLICATE_ROWS = 50;
const SUGGESTED_TEMPLATE_NAME = 'Sugerencia automática';

type CsvFileRow = typeof csvFiles.$inferSelect;

function parseUpload(text: string, delimiter?: CsvDelimiter) {
  try {
    return parseCsv(text, delimiter);
  } catch (error) {
    throw new CommandError('invalid_input', error instanceof Error ? error.message : 'invalid CSV');
  }
}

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

/**
 * A legacy template may still name targets this build dropped (`operations.sale.price`);
 * it goes back to mapping review instead of auto-loading and silently dropping columns.
 */
function templateTargetsKnown(mapping: CsvMapping, category: CsvTarget): boolean {
  try {
    checkMapping(mapping, category);
    return true;
  } catch {
    return false;
  }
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

/** Every stored row of the file, in upload order. */
async function storedRows(tx: Tx, fileId: string): Promise<CsvRowPayload[]> {
  const stored = await tx
    .select({ payload: inboundRecords.payload })
    .from(inboundRecords)
    .where(eq(inboundRecords.csvFileId, fileId))
    .orderBy(asc(inboundRecords.id));
  return stored.map((row) => csvRowPayload(row.payload));
}

function valueAt(values: Record<string, unknown>, path: string): unknown {
  let node: unknown = values;
  for (const part of path.split('.')) {
    if (typeof node !== 'object' || node === null) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

/** Normalized phone/email of one sampled row, ready to compare with stored contacts. */
type RowContacts = { row_index: number; contacts: Array<{ kind: 'phone' | 'email'; value: string }> };

async function rowContacts(
  tx: Tx,
  accountId: string,
  picked: Array<{ row_index: number; values: Record<string, unknown> }>,
): Promise<RowContacts[]> {
  const [account] = await tx
    .select({ country: accounts.country })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .limit(1);
  if (!account) return [];

  return picked.map(({ row_index: rowIndex, values }) => {
    const contacts: RowContacts['contacts'] = [];
    const phone = valueAt(values, 'contacts.phone');
    const email = valueAt(values, 'contacts.email');
    if (typeof phone === 'string' && phone.trim()) {
      const normalized = normalizePhone(phone, account.country);
      if (normalized) contacts.push({ kind: 'phone', value: normalized });
    }
    if (typeof email === 'string' && email.trim()) {
      const normalized = normalizeEmail(email);
      if (normalized) contacts.push({ kind: 'email', value: normalized });
    }
    return { row_index: rowIndex, contacts };
  });
}

/**
 * Contact collisions a lead load would hit. A warning only: the first row of a pair
 * wins in-file, and an existing lead's count says how many leads share the contact.
 */
async function findDuplicates(
  tx: Tx,
  accountId: string,
  picked: Array<{ row_index: number; values: Record<string, unknown> }>,
): Promise<CsvFileTestSummary['duplicates']> {
  const rows = await rowContacts(tx, accountId, picked);

  const firstRow = new Map<string, number>();
  const inFile: CsvFileTestSummary['duplicates']['in_file'] = [];
  for (const row of rows) {
    for (const contact of row.contacts) {
      const key = `${contact.kind}:${contact.value}`;
      const other = firstRow.get(key);
      if (other === undefined) {
        firstRow.set(key, row.row_index);
      } else if (inFile.length < DUPLICATE_ROWS) {
        inFile.push({ row_index: row.row_index, other_row_index: other });
      }
    }
  }

  const values = [...new Set(rows.flatMap((row) => row.contacts.map((contact) => contact.value)))];
  const existing: CsvFileTestSummary['duplicates']['existing'] = [];
  if (values.length === 0) return { in_file: inFile, existing };

  const stored = await tx
    .select({ kind: leadContacts.kind, value: leadContacts.value, leadId: leadContacts.leadId })
    .from(leadContacts)
    .where(and(
      eq(leadContacts.accountId, accountId),
      inArray(leadContacts.kind, ['phone', 'email']),
      inArray(leadContacts.value, values),
    ));
  const leadsByContact = new Map<string, Set<string>>();
  for (const contact of stored) {
    const key = `${contact.kind}:${contact.value}`;
    const leadIds = leadsByContact.get(key) ?? new Set<string>();
    leadIds.add(contact.leadId);
    leadsByContact.set(key, leadIds);
  }

  for (const row of rows) {
    if (existing.length >= DUPLICATE_ROWS) break;
    const leadIds = new Set<string>();
    for (const contact of row.contacts) {
      for (const leadId of leadsByContact.get(`${contact.kind}:${contact.value}`) ?? []) {
        leadIds.add(leadId);
      }
    }
    if (leadIds.size > 0) existing.push({ row_index: row.row_index, lead_count: leadIds.size });
  }

  return { in_file: inFile, existing };
}

/**
 * The gate: map up to 100 seeded rows through the real pipeline and report what it
 * rejected. Deterministic for one seed; writes nothing.
 */
async function testRows(
  tx: Tx,
  accountId: string,
  rows: CsvRowPayload[],
  mapping: CsvMapping,
  category: CsvTarget,
  seed: number,
): Promise<CsvFileTestSummary> {
  const picked = seededShuffle(rows.length, seed)
    .slice(0, TEST_ROWS)
    .map((index) => rows[index]!)
    // File order keeps the duplicate report stable across seeds.
    .sort((left, right) => left.row_index - right.row_index);
  // A required target nobody mapped rejects every row: the load would hit it too.
  const mapped = new Set(mapping.fields.map((field) => field.target));
  const missing = CSV_REQUIRED_GROUPS
    .filter((group) => group.target === category && !group.anyOf.some((path) => mapped.has(path)))
    .map((group) => `Mapeo incompleto — ${group.message}`);

  const errorRows: CsvFileTestSummary['error_rows'] = [];
  const counts = new Map(mapping.fields.map((field) => [field.target, 0]));
  const values: Array<{ row_index: number; values: Record<string, unknown> }> = [];
  for (const { row, row_index: rowIndex } of picked) {
    const result = applyMapping(row, mapping, category);
    const errors = [...missing, ...result.errors];
    for (const refusal of csvRowRefusals(category, result.values)) {
      if (refusal === 'sin teléfono ni correo'
        && !mapped.has('contacts.phone') && !mapped.has('contacts.email')) continue;
      if (refusal === 'Falta el nombre de la propiedad' && !mapped.has('name')) continue;
      if (refusal.startsWith('Tipo de propiedad') && !mapped.has('kind')) continue;
      errors.push(refusal);
    }
    if (errors.length > 0) errorRows.push({ row_index: rowIndex, errors });
    values.push({ row_index: rowIndex, values: result.values });
    for (const field of mapping.fields) {
      const value = valueAt(result.values, field.target);
      if (value !== null && value !== undefined && value !== '') {
        counts.set(field.target, counts.get(field.target)! + 1);
      }
    }
  }
  return {
    tested: picked.length,
    error_rows: errorRows,
    column_summary: [...counts].map(([target, count]) => ({ target, count })),
    // Properties upsert by external_id, so only leads can collide on a contact.
    duplicates: category === 'lead'
      ? await findDuplicates(tx, accountId, values)
      : { in_file: [], existing: [] },
  };
}

/** A test passes when no sampled row was rejected. */
function testPassed(test: CsvFileTestSummary): boolean {
  return test.error_rows.length === 0;
}

export const csvFileUploadHandler: Handler = async (tx, input, ctx) => {
  const parsed = csvFileUpload.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  requireProperty(ctx, parsed.category);

  const csv = parseUpload(parsed.csv, parsed.delimiter);
  const hash = columnsHash(csv.headers);
  const template = await findTemplate(tx, ctx.accountId, parsed.category, hash);
  const fileId = newId();
  const rows = csv.rows.map((row, index) => ({ row, row_index: index + 1 }));
  const compatible = template ? templateTargetsKnown(template.mapping, parsed.category) : false;
  // Auto-load is earned: the proven template must map the first 100 rows cleanly too.
  const autoTest = template?.proven && compatible
    ? await testRows(tx, ctx.accountId, rows, template.mapping, parsed.category, 0)
    : null;
  const autoLoad = autoTest !== null && testPassed(autoTest);
  const status: CsvFileStatus = autoLoad ? 'loading' : 'pending_mapping';

  await tx.insert(csvFiles).values({
    id: fileId,
    accountId: ctx.accountId,
    name: parsed.name,
    category: parsed.category,
    columnsHash: hash,
    rowCount: csv.rows.length,
    status,
    duplicateStrategy: parsed.duplicate_strategy,
    mapping: autoLoad ? template!.mapping : null,
    testState: autoTest ? (autoLoad ? 'passed' : 'failed') : 'untested',
    testSummary: autoTest,
    testRunAt: autoTest ? new Date() : null,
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
  const duplicateCount = csv.rows.length - rowCount;
  if (rowCount !== csv.rows.length) {
    await tx.update(csvFiles).set({
      rowCount,
      duplicateCount,
      status: rowCount === 0 ? 'loaded' : status,
      updatedAt: new Date(),
    }).where(eq(csvFiles.id, fileId));
  }

  const suggestion = suggestCsvMapping(parsed.category, csv.headers);
  return {
    output: {
      file_id: fileId,
      row_count: rowCount,
      duplicate_count: duplicateCount,
      columns_hash: hash,
      suggested_template: template
        ? {
          template_id: template.id,
          name: template.name,
          mapping: template.mapping,
          // An incompatible legacy template is editable: the user must fix its targets.
          proven: template.proven && compatible,
        }
        : suggestion
          ? {
            template_id: null,
            name: SUGGESTED_TEMPLATE_NAME,
            mapping: suggestion,
            proven: false,
          }
          : null,
    },
    events: autoLoad && rowCount > 0 ? [loadEvent(ctx.accountId, fileId)] : [],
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
  // A proven template may re-load the file, but only through the same test gate.
  const autoTest = template?.proven && templateTargetsKnown(template.mapping, parsed.category)
    ? await testRows(tx, ctx.accountId, await storedRows(tx, file.id), template.mapping, parsed.category, 0)
    : null;
  const autoLoad = autoTest !== null && testPassed(autoTest);
  const status: CsvFileStatus = autoLoad ? 'loading' : 'pending_mapping';
  await tx.update(csvFiles)
    .set({
      category: parsed.category,
      status,
      mapping: autoLoad ? template!.mapping : null,
      testState: autoTest ? (autoLoad ? 'passed' : 'failed') : 'untested',
      testSummary: autoTest,
      testRunAt: autoTest ? new Date() : null,
      updatedAt: new Date(),
    })
    .where(eq(csvFiles.id, file.id));

  return {
    output: { file_id: file.id, status },
    events: autoLoad ? [loadEvent(ctx.accountId, file.id)] : [],
  };
};

/** The mandatory gate: store the mapping, test 100 rows against it, load nothing. */
export const csvFileTestHandler: Handler = async (tx, input, ctx) => {
  const parsed = csvFileTest.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const file = await loadFile(tx, ctx.accountId, parsed.file_id);
  // Frozen while loading: a later batch must read the same mapping as the first (see worker).
  if (file.status === 'loading') {
    throw new CommandError('invalid_input', 'file is loading; its mapping is frozen');
  }
  const category = file.category as CsvTarget;
  requireProperty(ctx, category);
  checkMapping(parsed.mapping, category);

  const test = await testRows(tx, ctx.accountId, await storedRows(tx, file.id), parsed.mapping, category, parsed.seed);
  const passed = testPassed(test);

  await tx.update(csvFiles)
    .set({
      mapping: parsed.mapping,
      testState: passed ? 'passed' : 'failed',
      testSummary: test,
      testRunAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(csvFiles.id, file.id));

  return { output: { ...test, passed }, events: [] };
};

export const csvFileStartHandler: Handler = async (tx, input, ctx) => {
  const parsed = csvFileStart.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const file = await loadFile(tx, ctx.accountId, parsed.file_id);
  const category = file.category as CsvTarget;
  requireProperty(ctx, category);
  // Hard gate: the mapping this file was tested with is the only one it may load.
  if (file.testState !== 'passed' || !file.mapping) {
    throw new CommandError('invalid_input', 'file has not passed its mapping test');
  }
  checkMapping(file.mapping, category);
  await saveTemplate(tx, ctx.accountId, file, file.mapping);

  await tx.update(csvFiles)
    .set({ status: 'loading', updatedAt: new Date() })
    .where(eq(csvFiles.id, file.id));

  return {
    output: { file_id: file.id, status: 'loading' as const },
    events: [loadEvent(ctx.accountId, file.id)],
  };
};

/** Pick the duplicate strategy while the file still waits for a mapping. */
export const csvFileSetStrategyHandler: Handler = async (tx, input, ctx) => {
  const parsed = csvFileSetStrategy.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const file = await loadFile(tx, ctx.accountId, parsed.file_id);
  if (file.status !== 'pending_mapping') {
    throw new CommandError('invalid_input', 'file is no longer editable');
  }

  await tx.update(csvFiles)
    .set({ duplicateStrategy: parsed.duplicate_strategy, updatedAt: new Date() })
    .where(eq(csvFiles.id, file.id));

  return {
    output: { file_id: file.id, duplicate_strategy: parsed.duplicate_strategy },
    events: [],
  };
};

export const csvFileRetryHandler: Handler = async (tx, input, ctx) => {
  const parsed = csvFileRetry.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const file = await loadFile(tx, ctx.accountId, parsed.file_id);
  requireProperty(ctx, file.category as CsvTarget);
  // Retry replays the mapping the file was approved with, never the account's current template.
  // A stored mapping proves nothing: `csv_file.test` keeps it when the test fails.
  if (file.testState !== 'passed' || !file.mapping) {
    throw new CommandError('invalid_input', 'file has no approved mapping');
  }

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

  const rows = await storedRows(tx, file.id);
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
