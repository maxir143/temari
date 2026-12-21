import { and, eq, getTableColumns, sql } from 'drizzle-orm';
import type { AnyPgColumn, PgTable, PgUpdateSetSource } from 'drizzle-orm/pg-core';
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

const MAX_REWRITE_ATTEMPTS = 5;

async function rewriteRows(
  table: string,
  rows: CipherRow[],
  keys: readonly Buffer[],
  write: (id: string, expectedValue: string, newValue: string) => Promise<boolean>,
  reread: (id: string) => Promise<string | null | undefined>,
): Promise<number> {
  let count = 0;
  for (const row of rows) {
    if (row.value === null) continue;
    let current = row.value;
    let done = false;
    for (let attempt = 0; attempt < MAX_REWRITE_ATTEMPTS; attempt += 1) {
      let plain: string;
      try {
        plain = decryptSecret(current, keys);
      } catch {
        throw new Error(`${table} ${row.id} does not decrypt under SECRETS_KEY or SECRETS_KEY_PREVIOUS`);
      }
      const newValue = encryptSecret(plain, keys);
      if (await write(row.id, current, newValue)) {
        count += 1;
        done = true;
        break;
      }
      const next = await reread(row.id);
      if (next === null || next === undefined) {
        done = true;
        break;
      }
      current = next;
    }
    if (!done) {
      throw new Error(
        `${table} ${row.id} kept changing during re-encryption; aborting with no changes, rerun`,
      );
    }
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

    const cipherColumnOps = (
      table: PgTable,
      idColumn: AnyPgColumn,
      column: AnyPgColumn,
    ) => {
      const columns = getTableColumns(table);
      const key = Object.entries(columns).find(([, candidate]) => candidate === column)?.[0];
      if (key === undefined) throw new Error('cipher column not found on table');
      return {
        write: async (id: string, expectedValue: string, value: string) => {
          // Single cast: the dynamic column key cannot be expressed in PgUpdateSetSource.
          const patch = { [key]: value } as PgUpdateSetSource<PgTable>;
          const updated = await tx.update(table).set(patch)
            .where(and(eq(idColumn, id), eq(column, expectedValue)))
            .returning({ id: idColumn });
          return updated.length > 0;
        },
        reread: async (id: string) => {
          const [row] = await tx
            .select({ value: column })
            .from(table)
            .where(eq(idColumn, id));
          return row ? (row.value as string | null) : undefined;
        },
      };
    };

    const accountSecretOps = cipherColumnOps(
      accountSecrets,
      accountSecrets.id,
      accountSecrets.keyCiphertext,
    );
    const mcpServerOps = cipherColumnOps(mcpServers, mcpServers.id, mcpServers.keyCiphertext);
    const webhookOps = cipherColumnOps(
      webhookSubscriptions,
      webhookSubscriptions.id,
      webhookSubscriptions.secretCiphertext,
    );
    const connectionOps = cipherColumnOps(connections, connections.id, connections.credentials);
    const quarantineOps = cipherColumnOps(
      inboundQuarantine,
      inboundQuarantine.id,
      inboundQuarantine.bodyCiphertext,
    );

    for (const account of rows) {
      await tx.execute(sql`SELECT set_config('app.account_id', ${account.id}, true)`);

      const secrets = await tx
        .select({ id: accountSecrets.id, value: accountSecrets.keyCiphertext })
        .from(accountSecrets)
        .where(eq(accountSecrets.accountId, account.id));
      counts.account_secrets += await rewriteRows(
        'account_secrets',
        secrets,
        keys,
        accountSecretOps.write,
        accountSecretOps.reread,
      );

      const mcpKeys = await tx
        .select({ id: mcpServers.id, value: mcpServers.keyCiphertext })
        .from(mcpServers)
        .where(eq(mcpServers.accountId, account.id));
      counts.mcp_servers += await rewriteRows(
        'mcp_servers',
        mcpKeys,
        keys,
        mcpServerOps.write,
        mcpServerOps.reread,
      );

      const webhooks = await tx
        .select({ id: webhookSubscriptions.id, value: webhookSubscriptions.secretCiphertext })
        .from(webhookSubscriptions)
        .where(eq(webhookSubscriptions.accountId, account.id));
      counts.webhook_subscriptions += await rewriteRows(
        'webhook_subscriptions',
        webhooks,
        keys,
        webhookOps.write,
        webhookOps.reread,
      );

      const connectionCredentials = await tx
        .select({ id: connections.id, value: connections.credentials })
        .from(connections)
        .where(eq(connections.accountId, account.id));
      counts.connections += await rewriteRows(
        'connections',
        connectionCredentials,
        keys,
        connectionOps.write,
        connectionOps.reread,
      );
    }

    const quarantine = await tx
      .select({ id: inboundQuarantine.id, value: inboundQuarantine.bodyCiphertext })
      .from(inboundQuarantine);
    counts.inbound_quarantine = await rewriteRows(
      'inbound_quarantine',
      quarantine,
      keys,
      quarantineOps.write,
      quarantineOps.reread,
    );

    return counts;
  });
}
