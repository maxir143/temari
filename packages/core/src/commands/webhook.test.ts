import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { events, isInternalEvent, type Actor, type EventType, type Scope } from '@temari/contracts';
import { fileURLToPath } from 'node:url';
import { eq, isNull } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { authenticateApiKey, ROLE_SCOPES, sha256Hex } from '../identity.ts';
import { newId } from '../ids.ts';
import { executeCommand, executeQuery, type CommandContext } from '../index.ts';
import { schema } from '../testing.ts';;
import { decryptSecret } from '../secrets.ts';
import { createTestDb } from '../testing.ts';
import { createWebhookCreateHandler } from './webhook-create.ts';

const accountA = '018f0000-0000-7000-8000-00000000000a';
const accountB = '018f0000-0000-7000-8000-00000000000b';
const secretsKey = `${'a'.repeat(43)}=`;
const handlers = {
  'webhook.create': createWebhookCreateHandler({ secretsKey, allowPrivate: false }),
};

const actor: Actor = { type: 'api_key', id: 'key_test' };
const input = {
  url: 'https://hooks.example.com/temari',
  event_types: ['temari.lead.ingested.v1'],
};

function context(accountId: string, scopes: Scope[] = ['webhooks:write', 'leads:read']): CommandContext {
  return { accountId, actor, correlationId: 'cmd_test', scopes };
}

type CreateResult = { webhook_id: string; secret: string };
type ListResult = {
  items: Array<{
    id: string;
    url: string;
    event_types: string[];
    status: string;
    created_at: string;
  }>;
};

function create(db: Db, accountId: string, value: unknown = input): Promise<CreateResult> {
  return executeCommand(db, 'webhook.create', value, context(accountId), handlers) as Promise<CreateResult>;
}

function list(db: Db, accountId: string): Promise<ListResult> {
  return executeQuery(db, 'webhook.list', {}, context(accountId)) as Promise<ListResult>;
}

async function dbWithSqlLog() {
  const client = new PGlite({ extensions: { pg_trgm } });
  const statements: string[] = [];
  const db = drizzle(client, {
    schema,
    logger: { logQuery: (query: string) => statements.push(query) },
  });
  await migrate(db, { migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)) });
  statements.length = 0;
  return { db, statements };
}

describe('webhook subscriptions', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
    await db.insert(schema.accounts).values([
      { id: accountA, name: 'A', country: 'MX', timezone: 'America/Mexico_City' },
      { id: accountB, name: 'B', country: 'MX', timezone: 'America/Mexico_City' },
    ]);
  }, 30_000);

  it('grants webhooks:write to owner and admin but not to agent', () => {
    expect(ROLE_SCOPES.owner).toContain('webhooks:write');
    expect(ROLE_SCOPES.admin).toContain('webhooks:write');
    expect(ROLE_SCOPES.agent).not.toContain('webhooks:write');
    expect(Object.keys(events)).toContain('temari.lead.ingested.v1');
  });

  it('strips webhooks:write from an agent key even when it was stored on the key', async () => {
    const userId = newId();
    const rawKey = `tmr_${'agent'.repeat(10)}`;
    await db.insert(schema.users).values({ id: userId, email: 'agent@example.com' });
    await db.insert(schema.memberships).values({ accountId: accountA, userId, role: 'agent' });
    await db.insert(schema.apiKeys).values({
      id: newId(),
      accountId: accountA,
      createdByUserId: userId,
      name: 'agent',
      prefix: rawKey.slice(0, 12),
      keyHash: sha256Hex(rawKey),
      scopes: ['webhooks:write', 'leads:read'],
    });

    const auth = await authenticateApiKey(db, rawKey);
    expect(auth?.scopes).toEqual(['leads:read']);
    await expect(executeCommand(db, 'webhook.create', input, {
      accountId: auth!.accountId,
      actor: auth!.actor,
      correlationId: 'cmd_test',
      scopes: auth!.scopes,
    }, handlers)).rejects.toMatchObject({ code: 'forbidden' });
    expect(await db.select().from(schema.webhookSubscriptions)).toEqual([]);
  });

  it('returns the secret once and stores only its ciphertext', async () => {
    const result = await create(db, accountA);
    expect(result.secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);

    const rows = await db.select().from(schema.webhookSubscriptions);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: result.webhook_id,
      accountId: accountA,
      url: input.url,
      eventTypes: input.event_types,
      status: 'active',
      createdBy: actor.id,
      deletedAt: null,
    });
    expect(rows[0]!.secretCiphertext).not.toContain(result.secret);
    expect(decryptSecret(rows[0]!.secretCiphertext, secretsKey)).toBe(result.secret);

    const items = (await list(db, accountA)).items;
    expect(items).toHaveLength(1);
    expect(items[0]).toEqual({
      id: result.webhook_id,
      url: input.url,
      event_types: input.event_types,
      status: 'active',
      created_at: expect.any(String),
    });
    expect(JSON.stringify(items)).not.toContain(result.secret);
    expect(JSON.stringify(items)).not.toContain(rows[0]!.secretCiphertext);
  });

  it('rejects internal and unknown event types', async () => {
    const internalTypes = (Object.keys(events) as EventType[]).filter((type) => isInternalEvent(type));
    expect(internalTypes.length).toBeGreaterThanOrEqual(5);
    for (const type of internalTypes) {
      await expect(create(db, accountA, { ...input, event_types: [type] })).rejects.toMatchObject({
        code: 'invalid_input',
        message: 'event_type_invalid',
      });
    }
    await expect(create(db, accountA, {
      ...input,
      event_types: ['temari.not_a_real_event.v1'],
    })).rejects.toMatchObject({
      code: 'invalid_input',
      message: 'event_type_invalid',
    });
    await expect(create(db, accountA, {
      ...input,
      event_types: [input.event_types[0], input.event_types[0]],
    })).rejects.toMatchObject({ code: 'invalid_input' });
    expect(await db.select().from(schema.webhookSubscriptions)).toEqual([]);
    expect(await db.select().from(schema.outbox)).toEqual([]);
  });

  it('forbids an agent-scoped key and a private URL', async () => {
    await expect(executeCommand(db, 'webhook.create', input, context(accountA, ['leads:read', 'leads:write']), handlers))
      .rejects.toMatchObject({ code: 'forbidden' });
    await expect(create(db, accountA, { ...input, url: 'https://127.0.0.1/hook' }))
      .rejects.toMatchObject({ code: 'invalid_input', message: 'url_blocked' });
    expect(await db.select().from(schema.webhookSubscriptions)).toEqual([]);
  });

  it('allows at most ten active subscriptions per account', async () => {
    for (let i = 0; i < 10; i++) await create(db, accountA);
    await expect(create(db, accountA)).rejects.toMatchObject({
      code: 'invalid_input',
      message: 'webhook_limit',
    });
    const rows = await db.select().from(schema.webhookSubscriptions);
    expect(rows).toHaveLength(10);
    expect((await list(db, accountA)).items).toHaveLength(10);
  });

  it('locks the account row before counting active subscriptions', async () => {
    const { db: loggedDb, statements } = await dbWithSqlLog();
    await loggedDb.insert(schema.accounts).values({
      id: accountA,
      name: 'A',
      country: 'MX',
      timezone: 'America/Mexico_City',
    });
    statements.length = 0;

    await create(loggedDb, accountA);

    const lockAt = statements.findIndex((query) =>
      query.includes('from "accounts"') && query.toLowerCase().includes('for update'));
    const countAt = statements.findIndex((query) =>
      query.includes('count(*)') && query.includes('"webhook_subscriptions"'));
    expect(lockAt).toBeGreaterThanOrEqual(0);
    expect(countAt).toBeGreaterThan(lockAt);
    expect(statements.filter((query) => query.toLowerCase().includes('for update'))).toHaveLength(1);
  });

  it('never stores a one-time secret and refuses to replay it', async () => {
    const onceCtx = { ...context(accountA), idempotencyKey: 'create-webhook-once' };
    const result = await executeCommand(db, 'webhook.create', input, onceCtx, handlers) as CreateResult;

    const stored = await db.select().from(schema.idempotencyKeys);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.result).toBeNull();
    expect(JSON.stringify(stored)).not.toContain(result.secret);
    await expect(executeCommand(db, 'webhook.create', input, onceCtx, handlers)).rejects.toMatchObject({
      code: 'idempotency_conflict',
      message: 'one-time secret cannot be replayed',
    });
    expect(await db.select().from(schema.webhookSubscriptions)).toHaveLength(1);
  });

  it('keeps at most ten active rows for two concurrent creates at nine', async () => {
    for (let i = 0; i < 9; i++) await create(db, accountA, { ...input, url: `https://hook${i}.example.com` });
    const attempts = await Promise.allSettled([
      create(db, accountA, { ...input, url: 'https://hookA.example.com' }),
      create(db, accountA, { ...input, url: 'https://hookB.example.com' }),
    ]);
    expect(attempts.filter((attempt) => attempt.status === 'fulfilled')).toHaveLength(1);
    expect(attempts.filter((attempt) => attempt.status === 'rejected')).toHaveLength(1);
    expect(await db.select().from(schema.webhookSubscriptions)).toHaveLength(10);
  });

  it('hides a deleted subscription from the list and marks it disabled', async () => {
    const first = await create(db, accountA);
    await create(db, accountA, { ...input, url: 'https://second.example.com/hook' });

    await expect(executeCommand(db, 'webhook.delete', { webhook_id: first.webhook_id }, context(accountA)))
      .resolves.toEqual({ deleted: true });
    const items = (await list(db, accountA)).items;
    expect(items.map((item) => item.id)).toHaveLength(1);
    expect(items[0]?.id).not.toBe(first.webhook_id);

    const [row] = await db.select().from(schema.webhookSubscriptions)
      .where(isNull(schema.webhookSubscriptions.deletedAt));
    expect(row?.id).not.toBe(first.webhook_id);
    const deleted = await db.select().from(schema.webhookSubscriptions)
      .where(eq(schema.webhookSubscriptions.id, first.webhook_id));
    expect(deleted[0]).toMatchObject({ status: 'disabled', deletedAt: expect.any(Date) });
  });

  it('isolates list and delete by account', async () => {
    const created = await create(db, accountA);
    expect((await list(db, accountB)).items).toEqual([]);
    await expect(executeCommand(db, 'webhook.delete', { webhook_id: created.webhook_id }, context(accountB)))
      .rejects.toMatchObject({ code: 'not_found' });
    const rows = await db.select().from(schema.webhookSubscriptions);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: created.webhook_id, deletedAt: null, status: 'active' });
  });

  it('checks query scopes independently', async () => {
    const created = await create(db, accountA);
    await expect(executeQuery(db, 'webhook.list', {}, context(accountA, ['leads:read'])))
      .rejects.toMatchObject({ code: 'forbidden' });
    await expect(executeQuery(db, 'webhook.list', {}, context(accountA, ['webhooks:write'])))
      .resolves.toMatchObject({ items: [{ id: created.webhook_id, url: input.url }] });
  });
});
