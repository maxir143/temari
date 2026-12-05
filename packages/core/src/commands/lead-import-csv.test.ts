import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { executeCommand, type CommandContext } from '../pipeline.ts';
import { accounts, connections, inboundRecords, outbox } from '../db/schema.ts';
import { createTestDb } from '../testing.ts';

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

describe('lead.import_csv', () => {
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

  it('accepts every row verbatim with one secretless connection', async () => {
    const result = await executeCommand(db, 'lead.import_csv', { csv, mapping }, ctx);

    expect(result).toEqual({ rows: 3, accepted: 3, duplicates: 0 });
    const [connection] = await db.select().from(connections);
    expect(connection).toMatchObject({ accountId, source: 'csv', secretHash: null });
    expect(await db.select().from(connections)).toHaveLength(1);

    const records = await db.select().from(inboundRecords);
    expect(records).toHaveLength(3);
    expect(records[0]).toMatchObject({
      status: 'received',
      payload: {
        row: { name: NAME, email: EMAIL, phone: PHONE },
        mapping: { name: 'name', emails: ['email'], phones: ['phone'], attributes: [] },
      },
    });
    const events = await db.select().from(outbox);
    expect(events.filter((row) => row.type === 'temari.inbound.received.v1')).toHaveLength(3);
  });

  it('counts every row as a duplicate when the same file is imported again', async () => {
    await executeCommand(db, 'lead.import_csv', { csv, mapping }, ctx);

    const result = await executeCommand(db, 'lead.import_csv', { csv, mapping }, ctx);

    expect(result).toEqual({ rows: 3, accepted: 0, duplicates: 3 });
    expect(await db.select().from(inboundRecords)).toHaveLength(3);
    expect(await db.select().from(connections)).toHaveLength(1);
    const events = await db.select().from(outbox);
    expect(events.filter((row) => row.type === 'temari.inbound.received.v1')).toHaveLength(3);
  });

  it('treats a corrected mapping as a new import', async () => {
    const withWrongColumn = `name,email,wrong\n${NAME},${EMAIL},\n`;
    const wrongMapping = { name: 'name', emails: ['wrong'], phones: [] };
    const fixedMapping = { name: 'name', emails: ['email'], phones: [] };

    expect(await executeCommand(db, 'lead.import_csv', {
      csv: withWrongColumn, mapping: wrongMapping,
    }, ctx)).toEqual({ rows: 1, accepted: 1, duplicates: 0 });
    expect(await executeCommand(db, 'lead.import_csv', {
      csv: withWrongColumn, mapping: wrongMapping,
    }, ctx)).toEqual({ rows: 1, accepted: 0, duplicates: 1 });

    const result = await executeCommand(db, 'lead.import_csv', {
      csv: withWrongColumn, mapping: fixedMapping,
    }, ctx);
    expect(result).toEqual({ rows: 1, accepted: 1, duplicates: 0 });

    const records = await db.select().from(inboundRecords);
    expect(records).toHaveLength(2);
    expect(records.map((row) => (row.payload as { mapping: typeof fixedMapping }).mapping.emails))
      .toEqual([['wrong'], ['email']]);
    expect(await db.select().from(connections)).toHaveLength(1);
  });

  it('uses the oldest csv connection when the account has several', async () => {
    const laterId = '018f0000-0000-7000-8000-000000000001';
    const earlierId = '018f0000-0000-7000-8000-000000000002';
    await db.insert(connections).values([
      {
        id: laterId,
        accountId,
        source: 'csv',
        name: 'CSV later',
        secretHash: null,
        createdAt: new Date('2026-01-02T00:00:00Z'),
      },
      {
        id: earlierId,
        accountId,
        source: 'csv',
        name: 'CSV earlier',
        secretHash: null,
        createdAt: new Date('2026-01-01T00:00:00Z'),
      },
    ]);

    const result = await executeCommand(db, 'lead.import_csv', { csv, mapping }, ctx);

    expect(result).toEqual({ rows: 3, accepted: 3, duplicates: 0 });
    // The insert-first lookup also pins a secretless connection with our external ref.
    expect(await db.select().from(connections)).toHaveLength(3);
    const records = await db.select().from(inboundRecords);
    expect(records).toHaveLength(3);
    expect(records.every((row) => row.connectionId === earlierId)).toBe(true);
  });

  it('imports more than one insert batch with one event per accepted row', async () => {
    const rows = Array.from({ length: 510 }, (_, index) =>
      `Name ${index},user${index}@example.test`);
    const largeCsv = `name,email\n${rows.join('\n')}\n`;

    const result = await executeCommand(db, 'lead.import_csv', {
      csv: largeCsv, mapping: { name: 'name', emails: ['email'] },
    }, ctx);

    expect(result).toEqual({ rows: 510, accepted: 510, duplicates: 0 });
    expect(await db.select().from(inboundRecords)).toHaveLength(510);
    const events = await db.select().from(outbox);
    expect(events.filter((row) => row.type === 'temari.inbound.received.v1')).toHaveLength(510);
  });

  it('rejects an unknown mapped header and names it', async () => {
    await expect(executeCommand(db, 'lead.import_csv', {
      csv: `name,email\n${NAME},${EMAIL}\n`,
      mapping: { name: 'unknown_name', emails: ['email'] },
    }, ctx)).rejects.toMatchObject({
      code: 'invalid_input',
      message: 'Unknown CSV header: unknown_name',
    });

    expect(await db.select().from(inboundRecords)).toEqual([]);
  });

  it('requires at least one phone or email header', async () => {
    await expect(executeCommand(db, 'lead.import_csv', {
      csv: `name\n${NAME}\n`,
      mapping: { name: 'name' },
    }, ctx)).rejects.toMatchObject({ code: 'invalid_input' });

    expect(await db.select().from(inboundRecords)).toEqual([]);
  });
});
