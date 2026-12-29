import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { createWebhookCreateHandler } from './commands/webhook-create.ts';
import type { Db } from './db/client.ts';
import { accounts, idempotencyKeys, webhookSubscriptions } from './db/schema.ts';
import { withAccount, withSystem } from './db/scope.ts';
import { newId } from './ids.ts';
import { executeCommand, type CommandContext } from './pipeline.ts';
import { encryptSecret } from './secrets.ts';
import { createTestDb } from './testing.ts';

const accountA = '018f0000-0000-7000-8000-00000000000a';
const accountB = '018f0000-0000-7000-8000-00000000000b';
const secretsKey = `${'a'.repeat(43)}=`;
const webhookHandlers = {
  'webhook.create': createWebhookCreateHandler({ secretsKey, allowPrivate: false }),
};

function rows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  return (result as { rows?: T[] }).rows ?? [];
}

describe('account scope', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
    for (const id of [accountA, accountB]) {
      await db.insert(accounts).values({
        id,
        email: `${id}@example.test`,
        name: 'Test broker',
        country: 'MX',
        timezone: 'America/Mexico_City',
      });
    }
  });

  it('sees only the current account and fails closed without one', async () => {
    await withAccount(db, accountA, async (tx) => {
      await tx.insert(idempotencyKeys).values({
        accountId: accountA,
        key: 'idem-1',
        command: 'account.create',
        inputHash: 'hash',
        result: { ok: true },
      });
      expect(await tx.select().from(idempotencyKeys)).toHaveLength(1);
    });

    await withAccount(db, accountB, async (tx) => {
      expect(await tx.select().from(idempotencyKeys)).toEqual([]);
    });

    await withSystem(db, async (tx) => {
      expect(await tx.select().from(idempotencyKeys)).toEqual([]);
    });
  });

  it('rejects inserts when no account id is set', async () => {
    await expect(
      withSystem(db, async (tx) => {
        await tx.insert(idempotencyKeys).values({
          accountId: accountA,
          key: 'idem-system',
          command: 'account.create',
          inputHash: 'hash',
          result: { ok: true },
        });
      }),
    ).rejects.toThrow();

    expect(await db.select().from(idempotencyKeys)).toEqual([]);
  });

  it('rejects inserting a row for another account', async () => {
    await expect(
      withAccount(db, accountB, async (tx) => {
        await tx.insert(idempotencyKeys).values({
          accountId: accountA,
          key: 'idem-2',
          command: 'account.create',
          inputHash: 'hash',
          result: { ok: true },
        });
      }),
    ).rejects.toThrow();

    await withSystem(db, async (tx) => {
      expect(await tx.select().from(idempotencyKeys)).toEqual([]);
    });
  });

  it('forces RLS on webhook subscriptions and fails closed across accounts', async () => {
    const flags = rows<{ rowSecurity: boolean; forceRowSecurity: boolean }>(await db.execute(sql`
      select relrowsecurity as "rowSecurity", relforcerowsecurity as "forceRowSecurity"
      from pg_class where oid = 'webhook_subscriptions'::regclass
    `));
    expect(flags).toMatchObject([{ rowSecurity: true, forceRowSecurity: true }]);
    const policies = rows<{ policyName: string }>(await db.execute(sql`
      select policyname as "policyName" from pg_policies
      where schemaname = 'public' and tablename = 'webhook_subscriptions'
    `));
    expect(policies.map((policy) => policy.policyName)).toContain('tenant_isolation');

    const ctx: CommandContext = {
      accountId: accountA,
      actor: { type: 'api_key', id: 'scope_test' },
      correlationId: 'cmd_test_correlation',
      scopes: ['webhooks:write'],
    };
    const created = await executeCommand(db, 'webhook.create', {
      url: 'https://hooks.example.com/hook',
      event_types: ['temari.lead.ingested.v1'],
    }, ctx, webhookHandlers) as { webhook_id: string };

    await withAccount(db, accountB, async (tx) => {
      expect(await tx.select().from(webhookSubscriptions)).toEqual([]);
    });
    await withSystem(db, async (tx) => {
      expect(await tx.select().from(webhookSubscriptions)).toEqual([]);
    });
    await expect(withAccount(db, accountB, (tx) => tx.insert(webhookSubscriptions).values({
      id: newId(),
      accountId: accountA,
      url: 'https://hooks.example.com/hook',
      eventTypes: ['temari.lead.ingested.v1'],
      secretCiphertext: encryptSecret('whsec_placeholder', secretsKey),
      status: 'active',
      createdBy: 'scope_test',
    }))).rejects.toThrow();
    expect(await db.select().from(webhookSubscriptions)
      .where(eq(webhookSubscriptions.id, created.webhook_id))).toHaveLength(1);
  });
});
