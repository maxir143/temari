import { eq, sql } from 'drizzle-orm';
import type { Db } from './db/client.ts';
import {
  accountSecrets,
  accounts,
  connections,
  inboundQuarantine,
  mcpServers,
  webhookSubscriptions,
} from './db/schema.ts';
import { decryptSecret, encryptSecret } from './secrets.ts';

type CipherRow = { id: string; value: string | null };

async function rewriteRows(
  table: string,
  rows: CipherRow[],
  keys: readonly Buffer[],
  write: (id: string, value: string) => Promise<unknown>,
): Promise<number> {
  let count = 0;
  for (const row of rows) {
    if (row.value === null) continue;
    let plain: string;
    try {
      plain = decryptSecret(row.value, keys);
    } catch {
      throw new Error(`${table} ${row.id} does not decrypt under SECRETS_KEY or SECRETS_KEY_PREVIOUS`);
    }
    await write(row.id, encryptSecret(plain, keys));
    count += 1;
  }
  return count;
}

export async function reencryptSecrets(
  db: Db,
  keys: readonly Buffer[],
): Promise<Record<string, number>> {
  return db.transaction(async (tx) => {
    // Tenant tables have FORCE RLS granted only to temari_app, so read them scoped per
    // account the same way withAccount does, inside this one transaction.
    await tx.execute(sql`SET LOCAL ROLE temari_app`);
    const rows = await tx.select({ id: accounts.id }).from(accounts);

    const counts: Record<
      'account_secrets' | 'mcp_servers' | 'webhook_subscriptions' | 'connections' | 'inbound_quarantine',
      number
    > = {
      account_secrets: 0,
      mcp_servers: 0,
      webhook_subscriptions: 0,
      connections: 0,
      inbound_quarantine: 0,
    };

    for (const account of rows) {
      await tx.execute(sql`SELECT set_config('app.account_id', ${account.id}, true)`);

      const secrets = await tx
        .select({ id: accountSecrets.id, value: accountSecrets.keyCiphertext })
        .from(accountSecrets)
        .where(eq(accountSecrets.accountId, account.id));
      counts.account_secrets += await rewriteRows('account_secrets', secrets, keys, async (id, value) => {
        await tx.update(accountSecrets).set({ keyCiphertext: value })
          .where(eq(accountSecrets.id, id));
      });

      const mcpKeys = await tx
        .select({ id: mcpServers.id, value: mcpServers.keyCiphertext })
        .from(mcpServers)
        .where(eq(mcpServers.accountId, account.id));
      counts.mcp_servers += await rewriteRows('mcp_servers', mcpKeys, keys, async (id, value) => {
        await tx.update(mcpServers).set({ keyCiphertext: value })
          .where(eq(mcpServers.id, id));
      });

      const webhooks = await tx
        .select({ id: webhookSubscriptions.id, value: webhookSubscriptions.secretCiphertext })
        .from(webhookSubscriptions)
        .where(eq(webhookSubscriptions.accountId, account.id));
      counts.webhook_subscriptions += await rewriteRows(
        'webhook_subscriptions',
        webhooks,
        keys,
        async (id, value) => {
          await tx.update(webhookSubscriptions).set({ secretCiphertext: value })
            .where(eq(webhookSubscriptions.id, id));
        },
      );

      const connectionCredentials = await tx
        .select({ id: connections.id, value: connections.credentials })
        .from(connections)
        .where(eq(connections.accountId, account.id));
      counts.connections += await rewriteRows(
        'connections',
        connectionCredentials,
        keys,
        async (id, value) => {
          await tx.update(connections).set({ credentials: value })
            .where(eq(connections.id, id));
        },
      );
    }

    const quarantine = await tx
      .select({ id: inboundQuarantine.id, value: inboundQuarantine.bodyCiphertext })
      .from(inboundQuarantine);
    counts.inbound_quarantine = await rewriteRows('inbound_quarantine', quarantine, keys, async (id, value) => {
      await tx.update(inboundQuarantine).set({ bodyCiphertext: value })
        .where(eq(inboundQuarantine.id, id));
    });

    return counts;
  });
}
