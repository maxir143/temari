import { beforeEach, describe, expect, it } from 'vitest';
import { accountA, accountB, context, freshDb } from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { agentAvailability, apiKeys, connections, memberships, users } from '../db/schema.ts';
import { authenticateApiKey, sha256Hex } from '../identity.ts';
import { newId } from '../ids.ts';
import { executeCommand, type CommandContext } from '../pipeline.ts';
import { executeQuery } from './pipeline.ts';

const brokerEmail = 'Irene_CarriondeAlaniz@gmail.com';
const mailboxEmail = 'AnaSofia.ZarateTorrez@yahoo.com';
const ciphertext = 'encrypted-page-token-33';

function queryCtx(accountId: string): CommandContext {
  return { ...context(accountId), scopes: ['leads:read'] };
}

async function seedMember(db: Db, accountId: string, email: string): Promise<string> {
  const userId = newId();
  await db.insert(users).values({ id: userId, email });
  await db.insert(memberships).values({ accountId, userId, role: 'agent' });
  return userId;
}

async function seedSlot(
  db: Db,
  accountId: string,
  userId: string,
  weekday: number,
  startMinute: number,
  endMinute: number,
): Promise<void> {
  await db.insert(agentAvailability).values({
    id: newId(),
    accountId,
    userId,
    weekday,
    startMinute,
    endMinute,
    timezone: 'America/Mexico_City',
  });
}

describe('settings queries', () => {
  let db: Db;

  beforeEach(async () => {
    db = await freshDb();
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

  it('lists availability written by availability.set in the same minute format', async () => {
    const userA = await seedMember(db, accountA, brokerEmail);
    const otherUserA = await seedMember(db, accountA, mailboxEmail);
    await executeCommand(db, 'availability.set', {
      user_id: userA,
      timezone: 'Europe/Madrid',
      slots: [
        { weekday: 1, start_minute: 540, end_minute: 720 },
        { weekday: 3, start_minute: 0, end_minute: 60 },
      ],
    }, context(accountA));
    await executeCommand(db, 'availability.set', {
      user_id: otherUserA,
      timezone: 'America/Mexico_City',
      slots: [{ weekday: 5, start_minute: 600, end_minute: 660 }],
    }, context(accountA));

    const all = await executeQuery(db, 'availability.list', {}, queryCtx(accountA)) as {
      items: Array<Record<string, unknown>>;
    };
    expect(all.items).toEqual([
      { user_id: userA, weekday: 1, start: 540, end: 720, timezone: 'Europe/Madrid' },
      { user_id: userA, weekday: 3, start: 0, end: 60, timezone: 'Europe/Madrid' },
      { user_id: otherUserA, weekday: 5, start: 600, end: 660, timezone: 'America/Mexico_City' },
    ]);

    const filtered = await executeQuery(
      db, 'availability.list', { user_id: userA }, queryCtx(accountA),
    ) as { items: Array<Record<string, unknown>> };
    expect(filtered.items).toEqual(all.items.slice(0, 2));
  });

  it('refuses webhook.list to an agent-role key', async () => {
    const userId = await seedMember(db, accountA, 'Agente@Test.example.com');
    const keyId = newId();
    const rawKey = `tmr_${'agentreview'.repeat(6)}`;
    await db.insert(apiKeys).values({
      id: keyId,
      accountId: accountA,
      createdByUserId: userId,
      name: 'agent',
      prefix: rawKey.slice(0, 12),
      keyHash: sha256Hex(rawKey),
      scopes: ['webhooks:write', 'leads:read'],
    });
    const auth = await authenticateApiKey(db, rawKey);
    expect(auth?.scopes).not.toContain('webhooks:write');

    const ctx: CommandContext = {
      accountId: accountA,
      actor: auth!.actor,
      correlationId: 'review',
      scopes: auth!.scopes,
    };
    await expect(executeQuery(db, 'webhook.list', {}, ctx))
      .rejects.toMatchObject({ code: 'forbidden' });
  });

  it('lists availability in the stored minute format, filtered by user and account', async () => {
    const userA = await seedMember(db, accountA, brokerEmail);
    const otherUserA = await seedMember(db, accountA, mailboxEmail);
    const userB = await seedMember(db, accountB, 'MariaCristina59@nearbpo.com');
    await seedSlot(db, accountA, userA, 1, 540, 720);
    await seedSlot(db, accountA, userA, 2, 600, 780);
    await seedSlot(db, accountA, otherUserA, 3, 480, 660);
    await seedSlot(db, accountB, userB, 4, 900, 1080);

    const all = await executeQuery(db, 'availability.list', {}, queryCtx(accountA)) as {
      items: Array<Record<string, unknown>>;
    };
    expect(all.items).toEqual([
      { user_id: userA, weekday: 1, start: 540, end: 720, timezone: 'America/Mexico_City' },
      { user_id: userA, weekday: 2, start: 600, end: 780, timezone: 'America/Mexico_City' },
      { user_id: otherUserA, weekday: 3, start: 480, end: 660, timezone: 'America/Mexico_City' },
    ]);

    const filtered = await executeQuery(
      db,
      'availability.list',
      { user_id: userA },
      queryCtx(accountA),
    ) as { items: Array<{ user_id: string }> };
    expect(filtered.items.map((item) => item.user_id)).toEqual([userA, userA]);

    const otherAccount = await executeQuery(db, 'availability.list', {}, queryCtx(accountB)) as {
      items: Array<{ user_id: string }>;
    };
    expect(otherAccount.items.map((item) => item.user_id)).toEqual([userB]);

    await expect(executeQuery(
      db,
      'availability.list',
      { user_id: userB },
      queryCtx(accountA),
    )).resolves.toEqual({ items: [] });
  });
});
