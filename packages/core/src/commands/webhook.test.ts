import { events, isInternalEvent, type Actor, type EventType, type Scope } from '@temari/contracts';
import { eq, isNull } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { authenticateApiKey, sha256Hex } from '../identity.ts';
import { newId } from '../ids.ts';
import { executeCommand, executeQuery, type CommandContext } from '../index.ts';
import { schema } from '../testing.ts';;
import { decryptSecret } from '../secrets.ts';
import { createTestDb } from '../testing.ts';
import { createWebhookCreateHandler } from './webhook-create.ts';
import { loadWebhookSigningSecrets } from '../webhooks/index.ts';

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

describe('webhook subscriptions', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
    await db.insert(schema.accounts).values([
      { id: accountA, email: 'a@example.test', name: 'A', country: 'MX', timezone: 'America/Mexico_City' },
      { id: accountB, email: 'b@example.test', name: 'B', country: 'MX', timezone: 'America/Mexico_City' },
    ]);
  }, 30_000);

  it('forbids a key without webhooks:write', async () => {
    const rawKey = `tmr_${'reader'.repeat(10)}`;
    await db.insert(schema.apiKeys).values({
      id: newId(),
      accountId: accountA,
      name: 'reader',
      prefix: rawKey.slice(0, 12),
      keyHash: sha256Hex(rawKey),
      scopes: ['leads:read'],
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
    expect(internalTypes.length).toBeGreaterThanOrEqual(4);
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

  it('loads only live active signing secrets of the account, oldest first', async () => {
    const first = await create(db, accountA);
    const second = await create(db, accountA, { ...input, url: 'https://second.example.com/hook' });
    const disabled = await create(db, accountA, { ...input, url: 'https://third.example.com/hook' });
    const deleted = await create(db, accountA, { ...input, url: 'https://fourth.example.com/hook' });
    await create(db, accountB, { ...input, url: 'https://other.example.com/hook' });
    await db.update(schema.webhookSubscriptions).set({ status: 'disabled' })
      .where(eq(schema.webhookSubscriptions.id, disabled.webhook_id));
    await executeCommand(db, 'webhook.delete', { webhook_id: deleted.webhook_id }, context(accountA));

    const secrets = await loadWebhookSigningSecrets(db, accountA);
    expect(secrets.map((ciphertext) => decryptSecret(ciphertext, secretsKey)))
      .toEqual([first.secret, second.secret]);
    expect(await loadWebhookSigningSecrets(db, accountB)).toHaveLength(1);
    expect(await loadWebhookSigningSecrets(db, '018f0000-0000-7000-8000-0000000000ff')).toEqual([]);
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
