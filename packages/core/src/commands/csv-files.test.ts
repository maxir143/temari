import type { CsvMapping } from '@temari/contracts';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { accounts, csvFiles, csvMappings, inboundRecords, outbox } from '../db/schema.ts';
import { columnsHash } from '../ingestion/csv-parse.ts';
import { executeCommand, type CommandContext } from '../pipeline.ts';
import { executeQuery } from '../queries/pipeline.ts';
import { createTestDb } from '../testing.ts';

const accountId = '018f0000-0000-7000-8000-00000000000a';

const csv = [
  'Nombre,Correo,Recámaras',
  'Marta Escobar,marta@example.test,2',
  'Casa Roma,casa@example.test,3',
  'Casa Norte,casa2@example.test,',
  'Casa Sur,casa3@example.test,5',
  'Casa Este,casa4@example.test,1',
].join('\n');

const mapping: CsvMapping = {
  fields: [
    { target: 'name', columns: ['Nombre'], mode: 'single' },
    { target: 'contacts.email', columns: ['Correo'], mode: 'single' },
  ],
};

const propertyMapping: CsvMapping = {
  fields: [
    { target: 'name', columns: ['Nombre'], mode: 'single' },
    { target: 'kind', columns: ['Nombre'], mode: 'single', transforms: [{ op: 'enum_remap', map: {}, default: 'house' }] },
  ],
};

/** Every seventh row's price is not a number: a mapping that fails on part of the file. */
const bigCsv = [
  'Nombre,Correo,Precio',
  ...Array.from({ length: 150 }, (_, index) =>
    `Casa ${index + 1},casa${index + 1}@example.test,${index % 7 === 0 ? 'n/a' : index + 100}`),
].join('\n');

const priceMapping: CsvMapping = {
  fields: [{
    target: 'ref_id',
    columns: ['Precio'],
    mode: 'single',
    transforms: [{ op: 'parse_number' }],
  }],
};

function ctx(scopes: CommandContext['scopes'], actor: CommandContext['actor'] = { type: 'api_key', id: 'test_key' }): CommandContext {
  return { accountId, actor, correlationId: 'cmd_test', scopes };
}

const writeCtx = ctx(['leads:write']);
const propertyCtx = ctx(['leads:write', 'properties:write']);
const readCtx = ctx(['leads:read']);
const systemCtx = ctx([], { type: 'system', id: 'worker' });

const headers = ['Nombre', 'Correo', 'Recámaras'];

async function upload(db: Db, category: 'lead' | 'property' = 'lead', body = csv) {
  return executeCommand(db, 'csv_file.upload', { name: 'export.csv', category, csv: body }, category === 'lead' ? writeCtx : propertyCtx) as Promise<{
    file_id: string;
    row_count: number;
    duplicate_count: number;
    columns_hash: string;
    suggested_template: {
      template_id: string | null;
      name: string;
      mapping: CsvMapping;
      proven: boolean;
    } | null;
  }>;
}

type TestResult = {
  tested: number;
  passed: boolean;
  error_rows: { row_index: number; errors: string[] }[];
  column_summary: { target: string; count: number }[];
  duplicates: {
    in_file: { row_index: number; other_row_index: number }[];
    existing: { row_index: number; lead_count: number }[];
  };
};

function runTest(db: Db, fileId: string, runMapping: CsvMapping, seed?: number) {
  return executeCommand(db, 'csv_file.test', {
    file_id: fileId,
    mapping: runMapping,
    ...(seed === undefined ? {} : { seed }),
  }, writeCtx) as Promise<TestResult>;
}

/** The mapping is only persisted as a template once a test passed and start is called. */
async function passTestAndStart(db: Db, fileId: string, runMapping: CsvMapping) {
  await runTest(db, fileId, runMapping);
  return executeCommand(db, 'csv_file.start', { file_id: fileId }, writeCtx);
}

async function markProven(db: Db, target: 'lead' | 'property') {
  await db.update(csvMappings).set({ proven: true }).where(eq(csvMappings.target, target));
}

describe('csv_files gate columns', () => {
  it('defaults the test state to untested and rejects an unknown state', async () => {
    const db = await createTestDb();
    await db.insert(accounts).values({
      id: accountId, email: `${accountId}@example.test`, name: 'Test broker', country: 'MX', timezone: 'America/Mexico_City',
    });
    await db.insert(csvFiles).values({
      id: crypto.randomUUID(),
      accountId,
      name: 'export.csv',
      category: 'lead',
      columnsHash: columnsHash(headers),
      rowCount: 0,
    });

    const [file] = await db.select().from(csvFiles);
    expect(file).toMatchObject({
      testState: 'untested', mapping: null, testSummary: null, testRunAt: null,
    });
    // The CHECK is the only thing stopping a state no gate understands.
    await expect(
      db.update(csvFiles).set({ testState: 'approved' }),
    ).rejects.toThrow(/Failed query/);
  });
});

describe('columnsHash', () => {
  it('is order and whitespace insensitive but header-name sensitive', () => {
    expect(columnsHash(['b', 'a'])).toBe(columnsHash([' a', 'b ']));
    expect(columnsHash(['a', 'b'])).toHaveLength(64);
    expect(columnsHash(['a', 'b'])).not.toBe(columnsHash(['a', 'c']));
  });
});

describe('csv_file.upload', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
    await db.insert(accounts).values({
      id: accountId, email: `${accountId}@example.test`, name: 'Test broker', country: 'MX', timezone: 'America/Mexico_City',
    });
  });

  it('stores every row raw, untouched by the test gate, when no template matches the hash', async () => {
    const result = await upload(db);

    expect(result).toMatchObject({
      row_count: 5,
      duplicate_count: 0,
      columns_hash: columnsHash(headers),
    });
    const [file] = await db.select().from(csvFiles);
    expect(file).toMatchObject({
      name: 'export.csv',
      category: 'lead',
      status: 'pending_mapping',
      testState: 'untested',
      mapping: null,
      rowCount: 5,
      loadedCount: 0,
      failedCount: 0,
    });
    const rows = await db.select().from(inboundRecords);
    expect(rows).toHaveLength(5);
    expect(rows.every((row) => row.csvFileId === file?.id && row.loadState === 'pending')).toBe(true);
    expect(rows[0]?.payload).toEqual({
      row: { Nombre: 'Marta Escobar', Correo: 'marta@example.test', Recámaras: '2' },
      row_index: 1,
    });
    expect(await db.select().from(outbox)).toEqual([]);
  });

  it('stores nothing and reports every row as duplicate when the same file is uploaded again', async () => {
    await upload(db);

    const second = await upload(db);

    expect(second).toMatchObject({ row_count: 0, duplicate_count: 5 });
    const [file] = await db.select().from(csvFiles).where(eq(csvFiles.id, second.file_id));
    expect(file).toMatchObject({ status: 'loaded', rowCount: 0, duplicateCount: 5 });
    expect(await db.select().from(inboundRecords)).toHaveLength(5);
  });

  it('counts only the rows the connection did not already have', async () => {
    const twoRows = csv.split('\n').slice(0, 3).join('\n');
    await upload(db, 'lead', twoRows);

    const second = await upload(db);

    expect(second).toMatchObject({ row_count: 3, duplicate_count: 2 });
    const [file] = await db.select().from(csvFiles).where(eq(csvFiles.id, second.file_id));
    expect(file).toMatchObject({ status: 'pending_mapping', rowCount: 3, duplicateCount: 2 });
    expect(await db.select().from(inboundRecords)).toHaveLength(5);
  });

  it('suggests a mapping from the header synonyms when no template matches', async () => {
    const result = await upload(db);

    expect(result.suggested_template).toEqual({
      template_id: null,
      name: 'Sugerencia automática',
      proven: false,
      mapping: {
        fields: [
          { target: 'name', columns: ['Nombre'], mode: 'single' },
          { target: 'contacts.email', columns: ['Correo'], mode: 'single' },
        ],
      },
    });
  });

  it('prefers the saved template of the same hash over the synonym suggestion', async () => {
    await executeCommand(db, 'csv_mapping.save', {
      target: 'lead',
      name: 'guardada',
      mapping,
      columns_hash: columnsHash(headers),
    }, writeCtx);

    const result = await upload(db);

    expect(result.suggested_template).toMatchObject({
      name: 'guardada',
      mapping,
      proven: false,
    });
    expect(result.suggested_template?.template_id).toEqual(expect.any(String));
    const [file] = await db.select().from(csvFiles);
    // A template that never loaded is a suggestion: the file waits for a test.
    expect(file?.status).toBe('pending_mapping');
    expect(await db.select().from(outbox)).toEqual([]);
  });

  it('auto-loads through a proven template once its inline test passes', async () => {
    await executeCommand(db, 'csv_mapping.save', {
      target: 'lead',
      name: 'export.csv',
      mapping,
      columns_hash: columnsHash(headers),
    }, writeCtx);
    await db.update(csvMappings).set({ proven: true });

    const result = await upload(db);

    const [file] = await db.select().from(csvFiles);
    expect(file).toMatchObject({
      status: 'loading',
      testState: 'passed',
      mapping,
    });
    expect(file?.testSummary).toMatchObject({ tested: 5, error_rows: [] });
    expect(file?.testRunAt).toBeInstanceOf(Date);
    expect(result.suggested_template).toMatchObject({ proven: true });
    const events = await db.select().from(outbox);
    expect(events.map((event) => event.type)).toEqual(['temari.csv.file_load.v1']);
  });

  it('keeps a proven template from auto-loading when its inline test fails', async () => {
    const failing: CsvMapping = {
      fields: [{
        target: 'ref_id',
        columns: ['Nombre'],
        mode: 'single',
        transforms: [{ op: 'parse_number' }],
      }],
    };
    await executeCommand(db, 'csv_mapping.save', {
      target: 'lead',
      name: 'rota',
      mapping: failing,
      columns_hash: columnsHash(headers),
    }, writeCtx);
    await db.update(csvMappings).set({ proven: true });

    await upload(db);

    const [file] = await db.select().from(csvFiles);
    expect(file).toMatchObject({ status: 'pending_mapping', testState: 'failed' });
    expect(file?.testSummary?.error_rows).toHaveLength(5);
    expect(await db.select().from(outbox)).toEqual([]);
  });

  it('keeps a proven template with legacy targets from auto-loading', async () => {
    // Proven before the canonical shape: the target no longer exists in this build.
    await db.insert(csvMappings).values({
      id: '018f0000-0000-7000-8000-0000000000b1',
      accountId,
      target: 'property',
      name: 'vieja',
      mapping: { fields: [{ target: 'operations.sale.price', columns: ['Nombre'], mode: 'single' }] },
      columnsHash: columnsHash(headers),
      proven: true,
    });

    const result = await upload(db, 'property');

    const [file] = await db.select().from(csvFiles);
    expect(file).toMatchObject({ status: 'pending_mapping', testState: 'untested', mapping: null });
    // Editable: the panel hides mapping adjustment behind `proven`, and the targets need fixing.
    expect(result.suggested_template).toMatchObject({ proven: false });
    expect(await db.select().from(outbox)).toEqual([]);
  });

  it('refuses a property upload without the inventory right', async () => {
    await expect(executeCommand(db, 'csv_file.upload', {
      name: 'inmuebles.csv', category: 'property', csv,
    }, writeCtx)).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('lists the file for the account, with its test state and no summary yet', async () => {
    const { file_id } = await upload(db);
    const listed = await executeQuery(db, 'csv_file.list', {}, readCtx) as {
      items: { id: string; name: string; status: string; test_state: string; test_summary: unknown; mapping: unknown }[];
    };
    expect(listed.items).toEqual([
      expect.objectContaining({
        id: file_id,
        name: 'export.csv',
        status: 'pending_mapping',
        test_state: 'untested',
        test_summary: null,
        mapping: null,
      }),
    ]);
  });
});

describe('csv_file.test', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
    await db.insert(accounts).values({
      id: accountId, email: `${accountId}@example.test`, name: 'Test broker', country: 'MX', timezone: 'America/Mexico_City',
    });
  });

  it('passes every row of a small file and stores the mapping on the file', async () => {
    const { file_id } = await upload(db);
    const before = await db.select().from(outbox);

    const result = await runTest(db, file_id, mapping);

    expect(result).toEqual({
      tested: 5,
      passed: true,
      error_rows: [],
      column_summary: [
        { target: 'name', count: 5 },
        { target: 'contacts.email', count: 5 },
      ],
      duplicates: { in_file: [], existing: [] },
    });
    const [file] = await db.select().from(csvFiles);
    expect(file).toMatchObject({
      status: 'pending_mapping',
      testState: 'passed',
      mapping,
    });
    expect(file?.testSummary).toEqual({
      tested: 5,
      error_rows: [],
      column_summary: result.column_summary,
      duplicates: { in_file: [], existing: [] },
    });
    // The gate reads; it never loads.
    const rows = await db.select().from(inboundRecords);
    expect(rows.every((row) => row.loadState === 'pending')).toBe(true);
    expect(await db.select().from(outbox)).toEqual(before);
  });

  it('counts the rows a target filled: an empty cell is null, not an error', async () => {
    const { file_id } = await upload(db);

    const result = await runTest(db, file_id, {
      fields: [
        { target: 'contacts.email', columns: ['Correo'], mode: 'single' },
        {
          target: 'ref_id',
          columns: ['Recámaras'],
          mode: 'single',
          transforms: [{ op: 'parse_number' }],
        },
      ],
    });

    // Row 3 has an empty bedroom count: null, and it does not fail the gate.
    expect(result).toMatchObject({ tested: 5, passed: true, error_rows: [] });
    expect(result.column_summary).toEqual([
      { target: 'contacts.email', count: 5 },
      { target: 'ref_id', count: 4 },
    ]);
    const [file] = await db.select().from(csvFiles);
    expect(file?.testState).toBe('passed');
  });

  it('tests at most 100 rows and is deterministic for one seed', async () => {
    const { file_id } = await upload(db, 'lead', bigCsv);

    const first = await runTest(db, file_id, priceMapping, 7);
    const again = await runTest(db, file_id, priceMapping, 7);
    const other = await runTest(db, file_id, priceMapping, 8);

    expect(first.tested).toBe(100);
    expect(first.passed).toBe(false);
    expect(first.error_rows.length).toBeGreaterThan(0);
    expect(again).toEqual(first);
    // Another seed samples other rows, so the failing set moves.
    expect(other.error_rows).not.toEqual(first.error_rows);
  });

  it('needs the write scope and a known target', async () => {
    const { file_id } = await upload(db);

    await expect(executeCommand(db, 'csv_file.test', {
      file_id, mapping,
    }, readCtx)).rejects.toMatchObject({ code: 'forbidden' });
    await expect(executeCommand(db, 'csv_file.test', {
      file_id,
      mapping: { fields: [{ target: 'nope', columns: ['Nombre'], mode: 'single' }] },
    }, writeCtx)).rejects.toMatchObject({ code: 'invalid_input' });
  });

  it('rejects every row when a required target group is unmapped', async () => {
    const { file_id } = await upload(db);

    const result = await runTest(db, file_id, {
      fields: [{ target: 'name', columns: ['Nombre'], mode: 'single' }],
    });

    expect(result.passed).toBe(false);
    expect(result.error_rows).toEqual(Array.from({ length: 5 }, (_, index) => ({
      row_index: index + 1,
      errors: ['Mapeo incompleto — Se necesita teléfono o correo'],
    })));
    const [file] = await db.select().from(csvFiles);
    expect(file?.testState).toBe('failed');
  });

  it('warns about an in-file contact collision without failing the test', async () => {
    const { file_id } = await upload(db, 'lead', [
      'Nombre,Correo',
      'Ana,ana@example.test',
      'Ana otra,ana@example.test',
      'Luis,luis@example.test',
    ].join('\n'));

    const result = await runTest(db, file_id, mapping);

    expect(result.passed).toBe(true);
    expect(result.error_rows).toEqual([]);
    expect(result.duplicates).toEqual({
      in_file: [{ row_index: 2, other_row_index: 1 }],
      existing: [],
    });
  });

  it('warns when a row\'s contact already belongs to a lead', async () => {
    await executeCommand(db, 'lead.ingest', {
      name: 'Ana',
      contacts: [{ kind: 'email', value: 'marta@example.test' }],
      source: 'api',
    }, writeCtx);
    const { file_id } = await upload(db);

    const result = await runTest(db, file_id, mapping);

    expect(result.passed).toBe(true);
    expect(result.duplicates.existing).toEqual([{ row_index: 1, lead_count: 1 }]);
  });

  it('reports a property row whose kind the mapper would refuse', async () => {
    const { file_id } = await upload(db, 'property', [
      'Nombre,Tipo',
      'Casa Roma,zeppelin',
      'Casa Sol,casa',
    ].join('\n'));

    const result = await executeCommand(db, 'csv_file.test', {
      file_id,
      mapping: {
        fields: [
          { target: 'name', columns: ['Nombre'], mode: 'single' },
          { target: 'kind', columns: ['Tipo'], mode: 'single' },
        ],
      },
    }, propertyCtx) as TestResult;

    expect(result).toMatchObject({
      tested: 2,
      passed: false,
      error_rows: [{ row_index: 1, errors: ['Tipo de propiedad desconocido: "zeppelin"'] }],
    });
  });

  it('reports the other refusals the load mapper would throw per row', async () => {
    const property = await upload(db, 'property', [
      'Nombre,Tipo,Precio,Moneda',
      ',casa,100,MXN',
      'Casa Sol,casa,100,',
      'Casa Luna,casa,200,MX',
      'Casa Este,casa,300,MXN',
    ].join('\n'));

    const result = await executeCommand(db, 'csv_file.test', {
      file_id: property.file_id,
      mapping: {
        fields: [
          { target: 'name', columns: ['Nombre'], mode: 'single' },
          { target: 'kind', columns: ['Tipo'], mode: 'single' },
          { target: 'financials.sale.price', columns: ['Precio'], mode: 'single' },
          { target: 'financials.sale.currency', columns: ['Moneda'], mode: 'single' },
        ],
      },
    }, propertyCtx) as TestResult;

    expect(result.error_rows).toEqual([
      { row_index: 1, errors: ['Falta el nombre de la propiedad'] },
      { row_index: 2, errors: ['La operación venta necesita una moneda de 3 letras (por ejemplo MXN)'] },
      { row_index: 3, errors: ['La operación venta necesita una moneda de 3 letras (por ejemplo MXN)'] },
    ]);

    const lead = await upload(db, 'lead', [
      'Nombre,Correo',
      'Casa Sin Correo,',
      'Casa Con Correo,casa@example.test',
    ].join('\n'));

    const leadResult = await executeCommand(db, 'csv_file.test', {
      file_id: lead.file_id,
      mapping,
    }, writeCtx) as TestResult;

    expect(leadResult.error_rows).toEqual([{ row_index: 1, errors: ['sin teléfono ni correo'] }]);
  });

  it('reports no duplicates when every row was already stored', async () => {
    await upload(db);
    const { file_id, row_count: rowCount } = await upload(db);
    expect(rowCount).toBe(0);

    const result = await runTest(db, file_id, mapping);

    expect(result).toMatchObject({
      tested: 0,
      passed: true,
      duplicates: { in_file: [], existing: [] },
    });
  });
});

describe('csv_file.set_strategy', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
    await db.insert(accounts).values({
      id: accountId, email: `${accountId}@example.test`, name: 'Test broker', country: 'MX', timezone: 'America/Mexico_City',
    });
  });

  it('stores the strategy while the file waits for a mapping', async () => {
    const { file_id } = await upload(db);
    const listed = await executeQuery(db, 'csv_file.list', {}, readCtx) as {
      items: { duplicate_strategy: string }[];
    };
    expect(listed.items[0]?.duplicate_strategy).toBe('append');

    const result = await executeCommand(db, 'csv_file.set_strategy', {
      file_id, duplicate_strategy: 'fill_blanks',
    }, writeCtx) as { duplicate_strategy: string };
    expect(result.duplicate_strategy).toBe('fill_blanks');
    const [file] = await db.select().from(csvFiles);
    expect(file?.duplicateStrategy).toBe('fill_blanks');
  });

  it('refuses to change the strategy once the file started loading', async () => {
    const { file_id } = await upload(db);
    await passTestAndStart(db, file_id, mapping);

    await expect(executeCommand(db, 'csv_file.set_strategy', {
      file_id, duplicate_strategy: 'overwrite',
    }, writeCtx)).rejects.toMatchObject({ code: 'invalid_input' });
  });
});

describe('csv.transform_preview', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
    await db.insert(accounts).values({
      id: accountId, email: `${accountId}@example.test`, name: 'Test broker', country: 'MX', timezone: 'America/Mexico_City',
    });
  });

  async function preview(fileId: string, seed: number, offset: number, size = 2) {
    return executeCommand(db, 'csv.transform_preview', {
      file_id: fileId, mapping, seed, offset, size,
    }, readCtx) as Promise<{
      total: number;
      rows: { row_index: number; values: Record<string, unknown>; errors: string[] }[];
      unmapped: string[];
      column_errors: string[];
    }>;
  }

  it('samples the same rows for the same seed and offset, and writes nothing', async () => {
    const { file_id } = await upload(db);
    const before = await db.select().from(outbox);

    const first = await preview(file_id, 7, 0);
    const again = await preview(file_id, 7, 0);
    const shifted = await preview(file_id, 7, 2);

    expect(first.total).toBe(5);
    expect(first.rows).toHaveLength(2);
    expect(again.rows).toEqual(first.rows);
    expect(shifted.rows).not.toEqual(first.rows);
    expect(first.unmapped).toEqual(['Recámaras']);
    expect(first.column_errors).toEqual([]);
    expect(await db.select().from(outbox)).toEqual(before);
  });

  it('reports the mapping column the file does not have', async () => {
    const { file_id } = await upload(db);
    const result = await executeCommand(db, 'csv.transform_preview', {
      file_id,
      mapping: { fields: [{ target: 'contacts.phone', columns: ['Teléfono'], mode: 'single' }] },
      seed: 1,
      offset: 0,
      size: 2,
    }, readCtx) as { column_errors: string[] };
    expect(result.column_errors).toEqual(['Unknown column: Teléfono']);
  });

  it('traces the source columns and the transform steps of each sampled row', async () => {
    const { file_id } = await upload(db);
    const result = await executeCommand(db, 'csv.transform_preview', {
      file_id,
      mapping: {
        fields: [
          {
            target: 'name',
            columns: ['Nombre'],
            mode: 'single',
            transforms: [{ op: 'upper' }],
          },
        ],
      },
      seed: 1,
      offset: 0,
      size: 1,
      trace: true,
    }, readCtx) as {
      rows: { trace?: Record<string, unknown> }[];
    };

    expect(result.rows[0]?.trace).toEqual({
      name: {
        source: {
          columns: [{ column: 'Nombre', value: 'Casa Este' }],
          resolved: 'Casa Este',
        },
        steps: [{ op: 'upper', before: 'Casa Este', after: 'CASA ESTE' }],
      },
    });
  });

  it('needs an explicit read scope', async () => {
    const { file_id } = await upload(db);
    await expect(executeCommand(db, 'csv.transform_preview', {
      file_id, mapping, seed: 1,
    }, ctx(['leads:write']))).rejects.toMatchObject({ code: 'forbidden' });
  });
});

describe('csv_file start, retag and retry', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
    await db.insert(accounts).values({
      id: accountId, email: `${accountId}@example.test`, name: 'Test broker', country: 'MX', timezone: 'America/Mexico_City',
    });
  });

  it('start refuses a file whose test never ran', async () => {
    const { file_id } = await upload(db);

    await expect(executeCommand(db, 'csv_file.start', { file_id }, writeCtx))
      .rejects.toMatchObject({ code: 'invalid_input' });
    const [file] = await db.select().from(csvFiles);
    expect(file?.status).toBe('pending_mapping');
    expect(await db.select().from(outbox)).toEqual([]);
  });

  it('start refuses a file whose test failed', async () => {
    const { file_id } = await upload(db);
    await runTest(db, file_id, {
      fields: [{
        target: 'ref_id',
        columns: ['Nombre'],
        mode: 'single',
        transforms: [{ op: 'parse_number' }],
      }],
    });

    await expect(executeCommand(db, 'csv_file.start', { file_id }, writeCtx))
      .rejects.toMatchObject({ code: 'invalid_input' });
    const [file] = await db.select().from(csvFiles);
    expect(file?.status).toBe('pending_mapping');
  });

  it('start loads the tested mapping, saving it as a template bound to the hash', async () => {
    const { file_id } = await upload(db);
    const result = await passTestAndStart(db, file_id, mapping) as { status: string };

    expect(result.status).toBe('loading');
    const listed = await executeQuery(db, 'csv_mapping.list', {}, readCtx) as {
      items: { name: string; columns_hash: string | null; proven: boolean }[];
    };
    expect(listed.items).toEqual([{
      id: expect.any(String),
      target: 'lead',
      name: 'export.csv',
      mapping,
      columns_hash: columnsHash(headers),
      proven: false,
      created_at: expect.any(String),
      updated_at: expect.any(String),
    }]);
    const events = await db.select().from(outbox);
    expect(events.map((event) => event.type)).toEqual(['temari.csv.file_load.v1']);
  });

  it('retag moves pending rows to the new category and waits for that category template', async () => {
    const { file_id } = await upload(db, 'property');
    const retagged = await executeCommand(db, 'csv_file.retag', {
      file_id, category: 'lead',
    }, writeCtx) as { status: string };

    expect(retagged.status).toBe('pending_mapping');
    const [file] = await db.select().from(csvFiles);
    expect(file).toMatchObject({ category: 'lead', testState: 'untested', mapping: null });
    const rows = await db.select().from(inboundRecords);
    expect(rows.every((row) => row.loadState === 'pending')).toBe(true);
  });

  it('retag loads at once when the new category has a proven template for the hash', async () => {
    const { file_id } = await upload(db);
    await executeCommand(db, 'csv_mapping.save', {
      target: 'property',
      name: 'inmuebles',
      mapping: propertyMapping,
      columns_hash: columnsHash(headers),
    }, propertyCtx);
    await markProven(db, 'property');

    const retagged = await executeCommand(db, 'csv_file.retag', {
      file_id, category: 'property',
    }, propertyCtx) as { status: string };
    expect(retagged.status).toBe('loading');
    const [file] = await db.select().from(csvFiles);
    expect(file).toMatchObject({ testState: 'passed', mapping: propertyMapping });
  });

  it('retry without an approved mapping is refused, with one it queues the file again', async () => {
    const { file_id } = await upload(db);
    await expect(executeCommand(db, 'csv_file.retry', { file_id }, writeCtx))
      .rejects.toMatchObject({ code: 'invalid_input' });

    await passTestAndStart(db, file_id, mapping);
    await executeCommand(db, 'csv_file.settle', { file_id }, systemCtx);

    const retried = await executeCommand(db, 'csv_file.retry', {
      file_id, scope: 'all',
    }, writeCtx) as { status: string };
    expect(retried.status).toBe('loading');
  });

  it('retry refuses a file whose test failed even though a mapping is stored', async () => {
    const { file_id } = await upload(db);
    await runTest(db, file_id, {
      fields: [{
        target: 'ref_id',
        columns: ['Nombre'],
        mode: 'single',
        transforms: [{ op: 'parse_number' }],
      }],
    });

    await expect(executeCommand(db, 'csv_file.retry', { file_id, scope: 'all' }, writeCtx))
      .rejects.toMatchObject({ code: 'invalid_input' });
    const [file] = await db.select().from(csvFiles);
    expect(file).toMatchObject({ status: 'pending_mapping', testState: 'failed' });
    expect(await db.select().from(outbox)).toEqual([]);
  });

  it('refuses a new mapping test while the file is loading', async () => {
    const { file_id } = await upload(db);
    await passTestAndStart(db, file_id, mapping);

    await expect(runTest(db, file_id, {
      fields: [{ target: 'contacts.email', columns: ['Correo'], mode: 'single' }],
    })).rejects.toMatchObject({ code: 'invalid_input' });
    const [file] = await db.select().from(csvFiles);
    expect(file).toMatchObject({ status: 'loading', mapping });
  });
});
