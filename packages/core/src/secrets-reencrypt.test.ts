import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { createMcpServerCreateHandler } from './commands/mcp-server.ts';
import { createSecretSetHandler } from './commands/secret-set.ts';
import { createWebhookCreateHandler } from './commands/webhook-create.ts';
import type { Db } from './db/client.ts';
import { newId } from './ids.ts';
import { executeCommand, type CommandContext } from './index.ts';
import { decryptSecret, encryptSecret } from './secrets.ts';
import { createTestDb, reencryptSecrets, schema } from './testing.ts';

const accountA = '018f0000-0000-7000-8000-00000000000a';
const accountB = '018f0000-0000-7000-8000-00000000000b';

function context(accountId: string): CommandContext {
  return {
    accountId,
    actor: { type: 'api_key', id: 'key_test' },
    correlationId: 'reencrypt_test',
    scopes: ['connections:write', 'webhooks:write'],
  };
}

type Seeded = {
  secretPlain: string;
  mcpKeyPlain: string;
  webhookSecret: string;
  ids: {
    mcpWithKey: string;
    mcpWithoutKey: string;
  };
};

async function seedStores(db: Db, keyA: Buffer): Promise<Seeded> {
  await db.insert(schema.accounts).values([
    { id: accountA, email: 'a@example.test', name: 'A', country: 'MX', timezone: 'America/Mexico_City' },
    { id: accountB, email: 'b@example.test', name: 'B', country: 'MX', timezone: 'America/Mexico_City' },
  ]);
  const handlers = {
    'secret.set': createSecretSetHandler({ secretsKey: keyA }),
    'mcp_server.create': createMcpServerCreateHandler({ secretsKey: keyA, allowPrivate: false }),
    'webhook.create': createWebhookCreateHandler({ secretsKey: keyA, allowPrivate: false }),
  };

  const secretPlain = 'sk-secret-value-1234';
  await executeCommand(db, 'secret.set', {
    provider: 'openai',
    label: 'chat',
    value: secretPlain,
  }, context(accountA), handlers);

  const mcpKeyPlain = 'sk-mcp-key-123456';
  const mcpWithKey = await executeCommand(db, 'mcp_server.create', {
    name: 'inventario',
    url: 'https://mcp.example.test/mcp',
    key: mcpKeyPlain,
  }, context(accountA), handlers) as { mcp_server_id: string };
  const mcpWithoutKey = await executeCommand(db, 'mcp_server.create', {
    name: 'sin-llave',
    url: 'https://mcp-b.example.test/mcp',
  }, context(accountB), handlers) as { mcp_server_id: string };

  const createdWebhook = await executeCommand(db, 'webhook.create', {
    url: 'https://hooks.example.test/temari',
    event_types: ['temari.lead.ingested.v1'],
  }, context(accountB), handlers) as { webhook_id: string; secret: string };

  return {
    secretPlain,
    mcpKeyPlain,
    webhookSecret: createdWebhook.secret,
    ids: {
      mcpWithKey: mcpWithKey.mcp_server_id,
      mcpWithoutKey: mcpWithoutKey.mcp_server_id,
    },
  };
}

async function expectAllUnder(db: Db, seeded: Seeded, key: Buffer): Promise<void> {
  const [accountSecret] = await db.select().from(schema.accountSecrets);
  expect(decryptSecret(accountSecret!.keyCiphertext, key)).toBe(seeded.secretPlain);

  const mcpRows = await db.select().from(schema.mcpServers);
  const mcpWithKey = mcpRows.find((row) => row.id === seeded.ids.mcpWithKey)!;
  expect(decryptSecret(mcpWithKey.keyCiphertext!, key)).toBe(seeded.mcpKeyPlain);
  const mcpWithoutKey = mcpRows.find((row) => row.id === seeded.ids.mcpWithoutKey)!;
  expect(mcpWithoutKey.keyCiphertext).toBeNull();

  const [webhook] = await db.select().from(schema.webhookSubscriptions);
  expect(decryptSecret(webhook!.secretCiphertext, key)).toBe(seeded.webhookSecret);
}

describe('reencryptSecrets', () => {
  let db: Db;
  const keyA = Buffer.alloc(32, 1);
  const keyB = Buffer.alloc(32, 2);
  const keyC = Buffer.alloc(32, 3);

  beforeEach(async () => {
    db = await createTestDb();
  });

  it('rewrites every stored ciphertext under the current key and counts rows', async () => {
    const seeded = await seedStores(db, keyA);

    const counts = await reencryptSecrets(db, [keyB, keyA]);

    expect(counts).toEqual({
      account_secrets: 1,
      mcp_servers: 1,
      webhook_subscriptions: 1,
    });
    await expectAllUnder(db, seeded, keyB);
  });

  it('rewrites rows in every account when running under forced RLS as temari_app', async () => {
    const seeded = await seedStores(db, keyA);
    const secretPlainB = 'sk-secret-value-9999';
    await executeCommand(db, 'secret.set', {
      provider: 'openai',
      label: 'chat',
      value: secretPlainB,
    }, context(accountB), {
      'secret.set': createSecretSetHandler({ secretsKey: keyA }),
    });

    const counts = await reencryptSecrets(db, [keyB, keyA]);

    expect(counts).toEqual({
      account_secrets: 2,
      mcp_servers: 1,
      webhook_subscriptions: 1,
    });
    await expectAllUnder(db, seeded, keyB);
    const allSecrets = await db.select().from(schema.accountSecrets);
    const byAccount = Object.fromEntries(
      allSecrets.map((row) => [row.accountId, decryptSecret(row.keyCiphertext, keyB)]),
    );
    expect(byAccount[accountA]).toBe(seeded.secretPlain);
    expect(byAccount[accountB]).toBe(secretPlainB);
  });

  it('rewrites rows in every account when the caller is a non-superuser', async () => {
    const seeded = await seedStores(db, keyA);
    const secretPlainB = 'sk-secret-value-9999';
    await executeCommand(db, 'secret.set', {
      provider: 'openai',
      label: 'chat',
      value: secretPlainB,
    }, context(accountB), {
      'secret.set': createSecretSetHandler({ secretsKey: keyA }),
    });

    // A non-superuser caller can only switch to temari_app if it is a member;
    // without the role switch in reencryptSecrets RLS hides every tenant row.
    await db.execute(sql`CREATE ROLE reencrypt_owner NOLOGIN NOSUPERUSER`);
    await db.execute(sql`GRANT temari_app TO reencrypt_owner`);
    await db.execute(sql`SET ROLE reencrypt_owner`);
    let counts: Record<string, number>;
    try {
      counts = await reencryptSecrets(db, [keyB, keyA]);
    } finally {
      await db.execute(sql`RESET ROLE`);
    }

    expect(counts).toEqual({
      account_secrets: 2,
      mcp_servers: 1,
      webhook_subscriptions: 1,
    });
    await expectAllUnder(db, seeded, keyB);
    const allSecrets = await db.select().from(schema.accountSecrets);
    const byAccount = Object.fromEntries(
      allSecrets.map((row) => [row.accountId, decryptSecret(row.keyCiphertext, keyB)]),
    );
    expect(byAccount[accountA]).toBe(seeded.secretPlain);
    expect(byAccount[accountB]).toBe(secretPlainB);
  });

  it('is idempotent when rerun with only the current key', async () => {
    const seeded = await seedStores(db, keyA);
    await reencryptSecrets(db, [keyB, keyA]);

    const counts = await reencryptSecrets(db, [keyB]);

    expect(counts).toEqual({
      account_secrets: 1,
      mcp_servers: 1,
      webhook_subscriptions: 1,
    });
    await expectAllUnder(db, seeded, keyB);
  });

  it('fails with table and id and rolls back when a row does not decrypt', async () => {
    const seeded = await seedStores(db, keyA);
    const unknownId = newId();
    await db.insert(schema.mcpServers).values({
      id: unknownId,
      accountId: accountA,
      name: 'llave-ajena',
      url: 'https://mcp.example.test/otra',
      keyCiphertext: encryptSecret('unknown-key-secret', keyC),
      createdBy: 'test',
    });

    await expect(reencryptSecrets(db, [keyB, keyA])).rejects.toThrow(
      `mcp_servers ${unknownId} does not decrypt under SECRETS_KEY or SECRETS_KEY_PREVIOUS`,
    );

    await expectAllUnder(db, seeded, keyA);
    const [accountSecret] = await db.select().from(schema.accountSecrets);
    expect(() => decryptSecret(accountSecret!.keyCiphertext, keyB)).toThrow();
  });
});
