import type { CsvMapping } from '@temari/contracts';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { accounts, connections, inboundRecords, outbox } from '../db/schema.ts';
import { executeCommand, type CommandContext } from '../pipeline.ts';
import { createTestDb } from '../testing.ts';

const accountId = '018f0000-0000-7000-8000-00000000000a';

const csv = [
  'Nombre,Correo,Teléfono,Latitud,Estado,Precio,Moneda',
  'Marta Escobar,marta@example.test,5297513644,,,',
  'Casa Roma,casa@example.test,,19.4,vendido,"2.500.000",MXN',
  'Casa Norte,casa2@example.test,,norte,,,',
].join('\n');

const propertyMapping: CsvMapping = {
  fields: [
    { target: 'name', columns: ['Nombre'], mode: 'single' },
    { target: 'kind', columns: ['Nombre'], mode: 'single', transforms: [{ op: 'enum_remap', map: { x: 'house' }, default: 'house' }] },
    { target: 'latitude', columns: ['Latitud'], mode: 'single', transforms: [{ op: 'parse_number' }] },
    { target: 'status', columns: ['Estado'], mode: 'single', transforms: [{ op: 'enum_remap', map: { vendido: 'closed' } }] },
    { target: 'operations.sale.price', columns: ['Precio'], mode: 'single', transforms: [{ op: 'parse_number' }] },
    { target: 'operations.sale.currency', columns: ['Moneda'], mode: 'single' },
  ],
};

function ctx(scopes: CommandContext['scopes']): CommandContext {
  return {
    accountId,
    actor: { type: 'api_key', id: 'test_key' },
    correlationId: 'cmd_test',
    scopes,
  };
}

const leadCtx = ctx(['leads:read', 'leads:write']);
const propertyCtx = ctx(['leads:write', 'properties:write']);

describe('csv.preview', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
    await db.insert(accounts).values({
      id: accountId,
      name: 'Test broker',
      country: 'MX',
      timezone: 'America/Mexico_City',
    });
  });

  it('returns headers, mapped sample rows and row errors without writing anything', async () => {
    const result = await executeCommand(db, 'csv.preview', {
      target: 'property', csv, mapping: propertyMapping,
    }, leadCtx) as {
      headers: string[];
      sample: { row: number; values: Record<string, unknown>; errors: string[] }[];
      column_errors: string[];
      unmapped: string[];
    };

    expect(result.headers).toEqual([
      'Nombre', 'Correo', 'Teléfono', 'Latitud', 'Estado', 'Precio', 'Moneda',
    ]);
    expect(result.sample).toHaveLength(3);
    expect(result.sample[1]).toEqual({
      row: 2,
      values: {
        name: 'Casa Roma',
        kind: 'house',
        status: 'closed',
        latitude: 19.4,
        operations: { sale: { price: 2500000, currency: 'MXN' } },
        metadata: { Correo: 'casa@example.test' },
      },
      errors: [],
    });
    expect(result.sample[2]?.errors).toEqual(['latitude: not a number: norte']);
    expect(result.column_errors).toEqual([]);
    expect(result.unmapped).toEqual(['Correo', 'Teléfono']);

    expect(await db.select().from(inboundRecords)).toEqual([]);
    expect(await db.select().from(outbox)).toEqual([]);
  });

  it('names an unknown column the mapping points at', async () => {
    const result = await executeCommand(db, 'csv.preview', {
      target: 'lead',
      csv: 'Nombre,Correo\nMarta,marta@example.test\n',
      mapping: {
        fields: [
          { target: 'name', columns: ['Nombre'], mode: 'single' },
          { target: 'contacts.email', columns: ['Correo'], mode: 'single' },
          { target: 'contacts.phone', columns: ['Teléfono'], mode: 'single' },
        ],
      },
    }, leadCtx) as { column_errors: string[] };

    expect(result.column_errors).toEqual(['Unknown column: Teléfono']);
  });

  it('refuses a target path outside the known fields', async () => {
    await expect(executeCommand(db, 'csv.preview', {
      target: 'lead',
      csv: 'Nombre\nMarta\n',
      mapping: { fields: [{ target: 'surname', columns: ['Nombre'], mode: 'single' }] },
    }, leadCtx)).rejects.toMatchObject({
      code: 'invalid_input',
      message: 'Unknown target: surname',
    });
  });

  it('refuses the jsonb roots: unmapped columns are preserved, never mapped', async () => {
    await expect(executeCommand(db, 'csv.preview', {
      target: 'lead',
      csv: 'Nombre\nMarta\n',
      mapping: { fields: [{ target: 'attributes', columns: ['Nombre'], mode: 'single' }] },
    }, leadCtx)).rejects.toMatchObject({
      code: 'invalid_input',
      message: 'Unknown target: attributes',
    });
  });
});

describe('csv.import', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
    await db.insert(accounts).values({
      id: accountId,
      name: 'Test broker',
      country: 'MX',
      timezone: 'America/Mexico_City',
    });
  });

  it('writes one inbound record per valid row and counts bad rows as skipped', async () => {
    const result = await executeCommand(db, 'csv.import', {
      target: 'property', csv, mapping: propertyMapping,
    }, propertyCtx);

    expect(result).toEqual({ imported: 2, skipped: 1 });
    const [connection] = await db.select().from(connections);
    expect(connection).toMatchObject({ accountId, source: 'csv', secretHash: null });

    const records = await db.select().from(inboundRecords);
    expect(records).toHaveLength(2);
    expect(records[1]?.payload).toMatchObject({
      target: 'property',
      row_index: 2,
      values: { name: 'Casa Roma' },
    });
    expect(records[0]?.status).toBe('received');

    const events = await db.select().from(outbox);
    expect(events.filter((row) => row.type === 'temari.inbound.received.v1')).toHaveLength(2);
  });

  it('counts a re-import as skipped instead of writing the rows twice', async () => {
    await executeCommand(db, 'csv.import', {
      target: 'property', csv, mapping: propertyMapping,
    }, propertyCtx);

    expect(await executeCommand(db, 'csv.import', {
      target: 'property', csv, mapping: propertyMapping,
    }, propertyCtx)).toEqual({ imported: 0, skipped: 3 });
    expect(await db.select().from(inboundRecords)).toHaveLength(2);
    expect(await db.select().from(connections)).toHaveLength(1);
  });

  it('imports leads from the same file', async () => {
    expect(await executeCommand(db, 'csv.import', {
      target: 'lead',
      csv: 'Nombre,Correo\nMarta,marta@example.test\nAdán,adan@example.test\n',
      mapping: {
        fields: [
          { target: 'name', columns: ['Nombre'], mode: 'single' },
          { target: 'contacts.email', columns: ['Correo'], mode: 'single' },
        ],
      },
    }, leadCtx)).toEqual({ imported: 2, skipped: 0 });
  });

  it('refuses a property import without the inventory right', async () => {
    await expect(executeCommand(db, 'csv.import', {
      target: 'property', csv, mapping: propertyMapping,
    }, leadCtx)).rejects.toMatchObject({ code: 'forbidden' });

    expect(await db.select().from(inboundRecords)).toEqual([]);
  });
});
