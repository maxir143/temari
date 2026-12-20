import { executeCommand, type CommandContext, type Db } from '@temari/core';
import { createTestDb, schema } from '@temari/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { drainOnce } from './drain.ts';
import { createMappers } from './mappers.ts';
import { createSubscribers } from './subscribers.ts';

const accountId = '018f0000-0000-7000-8000-00000000000a';

const csv = [
  'Nombre,Correo,Clase',
  'Marta Escobar,marta@example.test,casa',
  'Casa Roma,casa@example.test,casa',
  // The mapping gate checks a contact is non-empty; only the load rejects a malformed email.
  'Casa Correo Invalido,sin-correo,casa',
].join('\n');

const leadMapping = {
  fields: [
    { target: 'name', columns: ['Nombre'], mode: 'single' },
    { target: 'contacts.email', columns: ['Correo'], mode: 'single' },
  ],
};

const propertyMapping = {
  fields: [
    { target: 'name', columns: ['Nombre'], mode: 'single' },
    { target: 'kind', columns: ['Clase'], mode: 'single', transforms: [{ op: 'enum_remap', map: { casa: 'house' } }] },
  ],
};

const ctx: CommandContext = {
  accountId,
  actor: { type: 'api_key', id: 'test_key' },
  correlationId: 'cmd_test',
  scopes: ['leads:write', 'properties:write'],
};

async function drain(db: Db): Promise<void> {
  const subs = createSubscribers({ db, mailer: { send: vi.fn() }, mappers: createMappers() });
  for (let pass = 0; pass < 10; pass += 1) {
    if (await drainOnce(db, subs) === 0) break;
  }
}

async function uploadedFileId(db: Db): Promise<string> {
  const result = await executeCommand(db, 'csv_file.upload', {
    name: 'export.csv', category: 'lead', csv,
  }, ctx) as { file_id: string };
  return result.file_id;
}

/** The gate is mandatory: a file only loads after its mapping passed the test. */
async function startFile(db: Db, fileId: string, mapping = leadMapping): Promise<void> {
  await executeCommand(db, 'csv_file.test', { file_id: fileId, mapping }, ctx);
  await executeCommand(db, 'csv_file.start', { file_id: fileId }, ctx);
}

describe('CSV file load through the worker', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
    await db.insert(schema.accounts).values({
      id: accountId,
      email: 'test-broker@example.test',
      name: 'Test broker',
      country: 'MX',
      timezone: 'America/Mexico_City',
    });
  });

  it('loads the valid rows, flags the failing one and leaves the file partial', async () => {
    const fileId = await uploadedFileId(db);
    await startFile(db, fileId);
    await drain(db);

    expect(await db.select().from(schema.leads)).toHaveLength(2);
    const [file] = await db.select().from(schema.csvFiles);
    expect(file).toMatchObject({
      status: 'partial',
      rowCount: 3,
      loadedCount: 2,
      failedCount: 1,
    });
    const rows = await db.select().from(schema.inboundRecords);
    const failed = rows.filter((row) => row.loadState === 'failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]?.loadErrors).toEqual(['no valid contact']);
    expect(rows.filter((row) => row.loadState === 'loaded')).toHaveLength(2);
  });

  it('marks the template proven once a run loaded something', async () => {
    const fileId = await uploadedFileId(db);
    await startFile(db, fileId);
    await drain(db);

    const [template] = await db.select().from(schema.csvMappings);
    expect(template?.proven).toBe(true);
  });

  it('auto-loads a later upload of the same header set', async () => {
    const first = await uploadedFileId(db);
    await startFile(db, first);
    await drain(db);

    const second = await executeCommand(db, 'csv_file.upload', {
      name: 'export-2.csv',
      category: 'lead',
      csv: `${csv}\nCasa Nueva,nueva@example.test,casa\n`,
    }, ctx) as { suggested_template: { mapping: unknown } | null; file_id: string };
    expect(second.suggested_template).toMatchObject({ mapping: leadMapping });
    await drain(db);

    // The three repeated rows dedup; only the new one loads.
    expect(await db.select().from(schema.leads)).toHaveLength(3);
    const files = await db.select().from(schema.csvFiles);
    expect(files.find((file) => file.name === 'export-2.csv')).toMatchObject({
      status: 'loaded',
      rowCount: 1,
      loadedCount: 1,
    });
  });

  it('loads the mapping the file was started with, not the template edited later', async () => {
    const fileId = await uploadedFileId(db);
    await startFile(db, fileId);
    // The template is saved again after approval: the running file keeps the revision it tested.
    await db.update(schema.csvMappings).set({
      mapping: { fields: [{ target: 'name', columns: ['Correo'], mode: 'single' }] },
    });
    await drain(db);

    const leads = await db.select().from(schema.leads);
    expect(leads.map((lead) => lead.name).sort()).toEqual(['Casa Roma', 'Marta Escobar']);
  });

  it('retries the failed rows without touching the loaded ones', async () => {
    const fileId = await uploadedFileId(db);
    await startFile(db, fileId);
    await drain(db);

    await executeCommand(db, 'csv_file.retry', { file_id: fileId, scope: 'failed' }, ctx);
    await drain(db);

    const [file] = await db.select().from(schema.csvFiles);
    // The same row fails again: retry re-attempts it, it does not lose the file.
    expect(file).toMatchObject({ status: 'partial', loadedCount: 2, failedCount: 1 });
    expect(await db.select().from(schema.leads)).toHaveLength(2);
  });

  it('passes the file duplicate strategy to the lead loader', async () => {
    const duplicateCsv = [
      'Nombre,Correo,Telefono',
      'Marta Escobar,marta@example.test,55 1234 5678',
    ].join('\n');
    const strategyMapping = {
      fields: [
        { target: 'name', columns: ['Nombre'], mode: 'single' },
        { target: 'contacts.email', columns: ['Correo'], mode: 'single' },
        { target: 'contacts.phone', columns: ['Telefono'], mode: 'single' },
      ],
    };

    for (const strategy of ['append', 'fill_blanks', 'overwrite'] as const) {
      const local = await createTestDb();
      await local.insert(schema.accounts).values({
        id: accountId, email: 'test-broker@example.test', name: 'Test broker',
        country: 'MX', timezone: 'America/Mexico_City',
      });
      await executeCommand(local, 'lead.ingest', {
        name: 'Ana',
        contacts: [{ kind: 'email', value: 'marta@example.test' }],
        source: 'api',
      }, ctx);
      const { file_id: fileId } = await executeCommand(local, 'csv_file.upload', {
        name: 'export.csv', category: 'lead', csv: duplicateCsv,
      }, ctx) as { file_id: string };
      await executeCommand(local, 'csv_file.set_strategy', {
        file_id: fileId, duplicate_strategy: strategy,
      }, ctx);
      await executeCommand(local, 'csv_file.test', {
        file_id: fileId, mapping: strategyMapping,
      }, ctx);
      await executeCommand(local, 'csv_file.start', { file_id: fileId }, ctx);
      await drain(local);

      const [lead] = await local.select().from(schema.leads);
      const contacts = await local.select().from(schema.leadContacts);
      expect([strategy, lead?.name, contacts.length]).toEqual([
        strategy,
        strategy === 'overwrite' ? 'Marta Escobar' : 'Ana',
        strategy === 'append' ? 1 : 2,
      ]);
      const [file] = await local.select().from(schema.csvFiles);
      expect(file).toMatchObject({ status: 'loaded', loadedCount: 1 });
    }
  });

  it('retag requeues the failed rows under the new category', async () => {
    const fileId = await uploadedFileId(db);
    await startFile(db, fileId);
    await drain(db);

    await executeCommand(db, 'csv_mapping.save', {
      target: 'property',
      name: 'inmuebles',
      mapping: propertyMapping,
      columns_hash: (await db.select().from(schema.csvFiles))[0]!.columnsHash,
    }, ctx);
    // Only a proven template may re-load the file under another category, and only if it passes.
    await db.update(schema.csvMappings).set({ proven: true });
    const retagged = await executeCommand(db, 'csv_file.retag', {
      file_id: fileId, category: 'property',
    }, ctx) as { status: string };
    expect(retagged.status).toBe('loading');
    await drain(db);

    expect(await db.select().from(schema.properties)).toHaveLength(1);
    const [file] = await db.select().from(schema.csvFiles);
    expect(file).toMatchObject({ category: 'property', status: 'loaded', loadedCount: 3 });
  });
});
