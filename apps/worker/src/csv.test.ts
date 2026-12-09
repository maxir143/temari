import { executeCommand, type CommandContext, type Db } from '@temari/core';
import { schema } from '@temari/core/testing';;
import { createTestDb } from '@temari/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { drainOnce } from './drain.ts';
import { createMappers } from './mappers.ts';
import { createSubscribers } from './subscribers.ts';

const accountId = '018f0000-0000-7000-8000-00000000000a';
const NAME = 'Marta Escobar Griego';
const EMAIL = 'Yamileth.CarreroCarreon@nearbpo.com';
const PHONE = '5297-513-644';
const OTHER_NAME = 'Adán López Collado';
const OTHER_EMAIL = 'Andrea54@yahoo.com';

const csv = `name,email,phone\n${NAME},${EMAIL},${PHONE}\n${OTHER_NAME},${OTHER_EMAIL},\n,,\n`;
const mapping = { name: 'name', emails: ['email'], phones: ['phone'] };

const ctx: CommandContext = {
  accountId,
  actor: { type: 'api_key', id: 'test_key' },
  correlationId: 'cmd_test',
  scopes: ['leads:write'],
};

async function importAndDrain(db: Db, csv: string) {
  const result = await executeCommand(db, 'lead.import_csv', { csv, mapping }, ctx);
  const subs = createSubscribers({
    db,
    mailer: { send: vi.fn() },
    mappers: createMappers(),
  });
  for (let pass = 0; pass < 5; pass += 1) {
    if (await drainOnce(db, subs) === 0) break;
  }
  return result;
}

describe('CSV import through the worker', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
    await db.insert(schema.accounts).values({
      id: accountId,
      name: 'Test broker',
      country: 'MX',
      timezone: 'America/Mexico_City',
    });
  });

  it('drains three rows into two leads and one blocked record, then dedups a re-import', async () => {
    expect(await importAndDrain(db, csv))
      .toEqual({ rows: 3, accepted: 3, duplicates: 0 });

    expect(await db.select().from(schema.leads)).toHaveLength(2);
    const records = await db.select().from(schema.inboundRecords);
    expect(records.filter((row) => row.status === 'loaded')).toHaveLength(2);
    expect(records.filter((row) => row.status === 'blocked')).toHaveLength(1);
    expect(records.find((row) => row.status === 'blocked')?.reason).toBe('no phone or email');

    expect(await executeCommand(db, 'lead.import_csv', { csv, mapping }, ctx))
      .toEqual({ rows: 3, accepted: 0, duplicates: 3 });
    expect(await db.select().from(schema.leads)).toHaveLength(2);
    expect(await db.select().from(schema.inboundRecords)).toHaveLength(3);
  });

  it('drains a property import into an inventory row with a csv external ref', async () => {
    const propertyCtx: CommandContext = {
      ...ctx,
      scopes: ['leads:write', 'properties:write'],
    };
    const propertyCsv = 'Nombre,Clase,Estado,Recámaras\nCasa Roma,casa,disponible,3\n';
    const propertyMapping = {
      fields: [
        { target: 'name', columns: ['Nombre'], mode: 'single' },
        { target: 'kind', columns: ['Clase'], mode: 'single' },
        { target: 'status', columns: ['Estado'], mode: 'single' },
      ],
    };

    expect(await executeCommand(db, 'csv.import', {
      target: 'property',
      csv: propertyCsv,
      mapping: propertyMapping,
    }, propertyCtx)).toEqual({ imported: 1, skipped: 0 });

    const subs = createSubscribers({
      db,
      mailer: { send: vi.fn() },
      mappers: createMappers(),
    });
    for (let pass = 0; pass < 5; pass += 1) {
      if (await drainOnce(db, subs) === 0) break;
    }

    const properties = await db.select().from(schema.properties);
    expect(properties).toHaveLength(1);
    expect(properties[0]).toMatchObject({
      name: 'Casa Roma',
      kind: 'house',
      status: 'available',
    });
    const refs = await db.select().from(schema.propertyExternalRefs);
    expect(refs).toEqual([
      expect.objectContaining({
        source: 'csv',
        externalId: 'csv:1',
        propertyId: properties[0]!.id,
        metadata: { Recámaras: '3' },
      }),
    ]);
    expect((await db.select().from(schema.inboundRecords))[0]?.status).toBe('loaded');
  });

  it('never writes row contents to the console on success or block', async () => {
    const secret = 'SENSITIVE_CSV_VALUE_4d0c';
    const spies = (['log', 'info', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => {}));
    try {
      await importAndDrain(db, `name,email,phone\n${NAME},${EMAIL},\n${secret},,\n`);

      const logged = JSON.stringify(spies.flatMap((spy) => spy.mock.calls));
      expect(logged).not.toContain(secret);
      expect(logged).not.toContain(EMAIL);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
