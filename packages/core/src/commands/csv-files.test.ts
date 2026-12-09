import type { CsvMapping } from '@temari/contracts';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { accounts, csvFiles, inboundRecords, outbox } from '../db/schema.ts';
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

function ctx(scopes: CommandContext['scopes'], actor: CommandContext['actor'] = { type: 'api_key', id: 'test_key' }): CommandContext {
  return { accountId, actor, correlationId: 'cmd_test', scopes };
}

const writeCtx = ctx(['leads:write']);
const propertyCtx = ctx(['leads:write', 'properties:write']);
const readCtx = ctx(['leads:read']);
const systemCtx = ctx([], { type: 'system', id: 'worker' });

const headers = ['Nombre', 'Correo', 'Recámaras'];

async function upload(db: Db, category: 'lead' | 'property' = 'lead') {
  return executeCommand(db, 'csv_file.upload', { name: 'export.csv', category, csv }, category === 'lead' ? writeCtx : propertyCtx) as Promise<{
    file_id: string;
    row_count: number;
    columns_hash: string;
    suggested_template: { template_id: string; name: string; mapping: CsvMapping } | null;
  }>;
}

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
      id: accountId, name: 'Test broker', country: 'MX', timezone: 'America/Mexico_City',
    });
  });

  it('stores every row raw and waits for a mapping when no template matches the hash', async () => {
    const result = await upload(db);

    expect(result).toMatchObject({
      row_count: 5,
      columns_hash: columnsHash(headers),
      suggested_template: null,
    });
    const [file] = await db.select().from(csvFiles);
    expect(file).toMatchObject({
      name: 'export.csv',
      category: 'lead',
      status: 'pending_mapping',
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

  it('starts loading immediately when a template is bound to the same hash', async () => {
    await executeCommand(db, 'csv_mapping.save', {
      target: 'lead',
      name: 'export.csv',
      mapping,
      columns_hash: columnsHash(headers),
    }, writeCtx);

    const result = await upload(db);

    expect(result.suggested_template).toMatchObject({ name: 'export.csv', mapping });
    const [file] = await db.select().from(csvFiles);
    expect(file?.status).toBe('loading');
    const events = await db.select().from(outbox);
    expect(events.map((event) => event.type)).toEqual(['temari.csv.file_load.v1']);
  });

  it('refuses a property upload without the inventory right', async () => {
    await expect(executeCommand(db, 'csv_file.upload', {
      name: 'inmuebles.csv', category: 'property', csv,
    }, writeCtx)).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('lists the file for the account', async () => {
    const { file_id } = await upload(db);
    const listed = await executeQuery(db, 'csv_file.list', {}, readCtx) as {
      items: { id: string; name: string; status: string }[];
    };
    expect(listed.items).toEqual([
      expect.objectContaining({ id: file_id, name: 'export.csv', status: 'pending_mapping' }),
    ]);
  });
});

describe('csv.transform_preview', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
    await db.insert(accounts).values({
      id: accountId, name: 'Test broker', country: 'MX', timezone: 'America/Mexico_City',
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
      id: accountId, name: 'Test broker', country: 'MX', timezone: 'America/Mexico_City',
    });
  });

  it('start saves the mapping as a template bound to the hash and emits the load job', async () => {
    const { file_id } = await upload(db);
    const result = await executeCommand(db, 'csv_file.start', {
      file_id, mapping,
    }, writeCtx) as { status: string };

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
    expect(file?.category).toBe('lead');
    const rows = await db.select().from(inboundRecords);
    expect(rows.every((row) => row.loadState === 'pending')).toBe(true);
  });

  it('retag loads at once when the new category already has a template for the hash', async () => {
    const { file_id } = await upload(db);
    await executeCommand(db, 'csv_mapping.save', {
      target: 'property',
      name: 'inmuebles',
      mapping: propertyMapping,
      columns_hash: columnsHash(headers),
    }, propertyCtx);

    const retagged = await executeCommand(db, 'csv_file.retag', {
      file_id, category: 'property',
    }, propertyCtx) as { status: string };
    expect(retagged.status).toBe('loading');
  });

  it('retry without a template is refused, with one it queues the file again', async () => {
    const { file_id } = await upload(db);
    await expect(executeCommand(db, 'csv_file.retry', { file_id }, writeCtx))
      .rejects.toMatchObject({ code: 'invalid_input' });

    await executeCommand(db, 'csv_file.start', { file_id, mapping }, writeCtx);
    await executeCommand(db, 'csv_file.settle', { file_id }, systemCtx);

    const retried = await executeCommand(db, 'csv_file.retry', {
      file_id, scope: 'all',
    }, writeCtx) as { status: string };
    expect(retried.status).toBe('loading');
  });
});
