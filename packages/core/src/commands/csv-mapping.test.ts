import type { CsvMapping } from '@temari/contracts';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { accounts, csvMappings } from '../db/schema.ts';
import { executeCommand, type CommandContext } from '../pipeline.ts';
import { executeQuery } from '../queries/pipeline.ts';
import { createTestDb } from '../testing.ts';

const accountId = '018f0000-0000-7000-8000-00000000000a';

const mapping: CsvMapping = {
  fields: [
    { target: 'name', columns: ['Nombre'], mode: 'single' },
    { target: 'subtype', columns: ['Recámaras'], mode: 'single' },
  ],
};

const leadMapping: CsvMapping = {
  fields: [
    { target: 'name', columns: ['Nombre'], mode: 'single' },
    { target: 'contacts.email', columns: ['Correo'], mode: 'single' },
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

const writeCtx = ctx(['leads:write']);
const readCtx = ctx(['leads:read']);

describe('csv_mapping commands', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
    await db.insert(accounts).values({
      id: accountId,
      email: `${accountId}@example.test`,
      name: 'Test broker',
      country: 'MX',
      timezone: 'America/Mexico_City',
    });
  });

  it('saves by name, updates the same row, then deletes it', async () => {
    const first = await executeCommand(db, 'csv_mapping.save', {
      target: 'property', name: 'Idealista', mapping,
    }, writeCtx) as { mapping_id: string };

    const second = await executeCommand(db, 'csv_mapping.save', {
      target: 'property',
      name: 'Idealista',
      mapping: { fields: [{ target: 'name', columns: ['Título'], mode: 'single' }] },
    }, writeCtx) as { mapping_id: string };

    expect(second.mapping_id).toBe(first.mapping_id);
    const listed = await executeQuery(db, 'csv_mapping.list', {}, readCtx) as {
      items: { id: string; name: string; mapping: CsvMapping }[];
    };
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]?.mapping).toEqual({ fields: [{ target: 'name', columns: ['Título'], mode: 'single' }] });

    expect(await executeCommand(db, 'csv_mapping.delete', {
      mapping_id: first.mapping_id,
    }, writeCtx)).toEqual({ deleted: true });
    expect(await db.select().from(csvMappings)).toEqual([]);
  });

  it('updates by id and filters the list by target', async () => {
    const saved = await executeCommand(db, 'csv_mapping.save', {
      target: 'lead', name: 'Meta export', mapping: leadMapping,
    }, writeCtx) as { mapping_id: string };
    await executeCommand(db, 'csv_mapping.save', {
      target: 'property', name: 'Idealista', mapping,
    }, writeCtx);

    const updated = await executeCommand(db, 'csv_mapping.save', {
      mapping_id: saved.mapping_id,
      target: 'lead',
      name: 'Meta export v2',
      mapping: leadMapping,
    }, writeCtx) as { mapping_id: string };
    expect(updated.mapping_id).toBe(saved.mapping_id);

    const leads = await executeQuery(db, 'csv_mapping.list', { target: 'lead' }, readCtx) as {
      items: { name: string }[];
    };
    expect(leads.items.map((item) => item.name)).toEqual(['Meta export v2']);
  });

  it('refuses an unknown target path and a delete of another account mapping', async () => {
    await expect(executeCommand(db, 'csv_mapping.save', {
      target: 'property',
      name: 'Rota',
      mapping: { fields: [{ target: 'nope', columns: ['X'], mode: 'single' }] },
    }, writeCtx)).rejects.toMatchObject({ code: 'invalid_input' });

    await expect(executeCommand(db, 'csv_mapping.delete', {
      mapping_id: '018f0000-0000-7000-8000-0000000000ff',
    }, writeCtx)).rejects.toMatchObject({ code: 'not_found' });
  });
});
