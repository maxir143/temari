import { beforeEach, describe, expect, it } from 'vitest';
import { context } from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { agentAvailability, connections } from '../db/schema.ts';
import { newId } from '../ids.ts';
import { executeCommand, type CommandContext } from '../pipeline.ts';
import { createTestAccount, createTestDb } from '../testing.ts';
import { executeQuery } from './pipeline.ts';

const brokerEmail = 'Irene_CarriondeAlaniz@gmail.com';
const mailboxEmail = 'AnaSofia.ZarateTorrez@yahoo.com';
const ciphertext = 'encrypted-page-token-33';

function queryCtx(accountId: string): CommandContext {
  return { ...context(accountId), scopes: ['leads:read'] };
}

async function seedSlot(
  db: Db,
  accountId: string,
  weekday: number,
  startMinute: number,
  endMinute: number,
): Promise<void> {
  await db.insert(agentAvailability).values({
    id: newId(),
    accountId,
    weekday,
    startMinute,
    endMinute,
    timezone: 'America/Mexico_City',
  });
}

describe('settings queries', () => {
  let db: Db;
  let accountA: string;
  let accountB: string;

  beforeEach(async () => {
    db = await createTestDb();
    accountA = (await createTestAccount(db)).accountId;
    accountB = (await createTestAccount(db)).accountId;
  });

  it('lists connections without credentials or secret hashes', async () => {
    const apiId = newId();
    const csvId = newId();
    const createdAt = new Date('2026-12-04T12:00:00.000Z');
    await db.insert(connections).values([
      {
        id: apiId,
        accountId: accountA,
        source: 'api',
        name: 'Public API',
        externalRef: 'page-123',
        credentials: ciphertext,
        secretHash: 'hash-of-webhook-key',
        status: 'active',
        createdAt,
      },
      {
        id: csvId,
        accountId: accountA,
        source: 'csv',
        name: 'CSV import',
        status: 'disabled',
        createdAt: new Date('2026-12-04T12:02:00.000Z'),
      },
      {
        id: newId(),
        accountId: accountB,
        source: 'api',
        name: 'Other broker',
        externalRef: mailboxEmail,
        credentials: 'other-account-ciphertext',
        status: 'active',
        createdAt: new Date('2026-12-04T12:03:00.000Z'),
      },
    ]);

    const result = await executeQuery(db, 'connection.list', {}, queryCtx(accountA)) as {
      items: Array<Record<string, unknown>>;
    };
    const json = JSON.stringify(result);
    for (const secret of [
      ciphertext,
      'credentials',
      'secret_hash',
      'hash-of-webhook-key',
      'other-account-ciphertext',
      mailboxEmail,
    ]) {
      expect(json).not.toContain(secret);
    }

    expect(result.items.map((item) => item.id)).toEqual([apiId, csvId]);
    expect(result.items[0]).toEqual({
      id: apiId,
      kind: 'api',
      status: 'active',
      label: 'Public API',
      external_ref_display: 'page-123',
      created_at: createdAt.toISOString(),
    });
    expect(result.items[1]).toMatchObject({
      id: csvId,
      kind: 'csv',
      status: 'disabled',
      external_ref_display: null,
    });
  });

  it('never exposes secrets and stays inside the account', async () => {
    const apiId = newId();
    const csvId = newId();
    const secrets = [
      'encrypted-api-token',
      'api-webhook-key-hash',
      'tmrs_apiKeyThatMustNeverAppear',
      'outbox-other-account-secret',
    ];
    await db.insert(connections).values([
      {
        id: apiId,
        accountId: accountA,
        source: 'api',
        name: 'Public API',
        externalRef: 'api-ref-abc',
        credentials: 'encrypted-api-token',
        secretHash: 'api-webhook-key-hash',
        status: 'active',
      },
      {
        id: csvId,
        accountId: accountA,
        source: 'csv',
        name: 'CSV import',
        credentials: 'tmrs_apiKeyThatMustNeverAppear',
        status: 'disabled',
      },
      {
        id: newId(),
        accountId: accountB,
        source: 'api',
        name: 'Other broker',
        externalRef: 'other-api-ref',
        credentials: 'outbox-other-account-secret',
        status: 'active',
      },
    ]);

    const result = await executeQuery(db, 'connection.list', {}, queryCtx(accountA)) as {
      items: Array<Record<string, unknown>>;
    };
    const json = JSON.stringify(result);
    for (const secret of secrets) expect(json).not.toContain(secret);
    for (const key of [
      'credentials',
      'secret_hash',
      'secretHash',
      'refresh_token',
      'access_token',
      'whsec_',
      'tmrs_',
    ]) expect(json).not.toContain(key);

    expect(result.items.map((item) => item.id)).toEqual([apiId, csvId]);
    expect(result.items.map((item) => item.kind)).toEqual(['api', 'csv']);
    expect(result.items.map((item) => item.external_ref_display)).toEqual([
      'api-ref-abc', null,
    ]);
    for (const item of result.items) {
      expect(Object.keys(item).sort()).toEqual([
        'created_at', 'external_ref_display', 'id', 'kind', 'label', 'status',
      ].sort());
    }
  });

  it('lists the account availability written by availability.set in the same minute format', async () => {
    await executeCommand(db, 'availability.set', {
      timezone: 'Europe/Madrid',
      slots: [
        { weekday: 1, start_minute: 540, end_minute: 720 },
        { weekday: 3, start_minute: 0, end_minute: 60 },
      ],
    }, context(accountA));

    const listed = await executeQuery(db, 'availability.list', {}, queryCtx(accountA)) as {
      items: Array<Record<string, unknown>>;
    };
    expect(listed.items).toEqual([
      { weekday: 1, start: 540, end: 720, timezone: 'Europe/Madrid' },
      { weekday: 3, start: 0, end: 60, timezone: 'Europe/Madrid' },
    ]);

    await executeCommand(db, 'availability.set', {
      timezone: 'America/Mexico_City',
      slots: [{ weekday: 5, start_minute: 600, end_minute: 660 }],
    }, context(accountA));

    const replaced = await executeQuery(db, 'availability.list', {}, queryCtx(accountA)) as {
      items: Array<Record<string, unknown>>;
    };
    expect(replaced.items).toEqual([
      { weekday: 5, start: 600, end: 660, timezone: 'America/Mexico_City' },
    ]);
  });

  it('lists availability in the stored minute format, scoped to the account', async () => {
    await seedSlot(db, accountA, 1, 540, 720);
    await seedSlot(db, accountA, 2, 600, 780);
    await seedSlot(db, accountA, 3, 480, 660);
    await seedSlot(db, accountB, 4, 900, 1080);

    const all = await executeQuery(db, 'availability.list', {}, queryCtx(accountA)) as {
      items: Array<Record<string, unknown>>;
    };
    expect(all.items).toEqual([
      { weekday: 1, start: 540, end: 720, timezone: 'America/Mexico_City' },
      { weekday: 2, start: 600, end: 780, timezone: 'America/Mexico_City' },
      { weekday: 3, start: 480, end: 660, timezone: 'America/Mexico_City' },
    ]);

    const otherAccount = await executeQuery(db, 'availability.list', {}, queryCtx(accountB)) as {
      items: Array<Record<string, unknown>>;
    };
    expect(otherAccount.items).toEqual([
      { weekday: 4, start: 900, end: 1080, timezone: 'America/Mexico_City' },
    ]);
  });
});
