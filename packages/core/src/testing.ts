import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import type { Scope } from '@temari/contracts';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeAll } from 'vitest';
import { createAccount } from './commands/account-create.ts';
import type { Db } from './db/client.ts';
import * as schema from './db/schema.ts';
import { withSystem } from './db/scope.ts';
import { ALL_SCOPES, insertApiKey } from './identity.ts';
import { newId } from './ids.ts';
import type { CommandContext } from './pipeline.ts';

// Migrating costs ~2 s per database; loading a dump of a migrated one costs ~0.4 s.
// Cached per test file (vitest isolates modules per file).
let template: Promise<File | Blob> | undefined;

async function migratedTemplate(): Promise<File | Blob> {
  // security-pre.sql creates pg_trgm; PGlite ships it as a contrib
  // bundle that must be registered before migrate() runs.
  const client = new PGlite({ extensions: { pg_trgm } });
  await client.exec(readFileSync(new URL('./db/security-pre.sql', import.meta.url), 'utf8'));
  await migrate(drizzle(client, { schema }), {
    migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)),
  });
  await client.exec(readFileSync(new URL('./db/security.sql', import.meta.url), 'utf8'));
  const dump = await client.dumpDataDir('none');
  await client.close();
  return dump;
}

export async function createTestDb(): Promise<Db> {
  // Test-only key: direct callers of executeCommand use the configured default handlers.
  process.env.SECRETS_KEY ??= Buffer.alloc(32, 7).toString('base64');
  template ??= migratedTemplate();
  const client = await PGlite.create({ loadDataDir: await template, extensions: { pg_trgm } });
  open.push(client);
  return drizzle(client, { schema });
}

export async function createTestAccount(
  db: Db,
  overrides: {
    email?: string;
    name?: string;
    country?: 'MX' | 'ES';
    timezone?: string;
    scopes?: Scope[];
  } = {},
): Promise<{
  accountId: string;
  apiKey: string;
  keyId: string;
  ctx: CommandContext;
}> {
  const email = overrides.email ?? `test-${newId()}@example.test`;
  const scopes = overrides.scopes ?? [...ALL_SCOPES];
  return withSystem(db, async (tx) => {
    const { accountId } = await createAccount(tx, {
      email,
      name: overrides.name ?? 'Test broker',
      country: overrides.country ?? 'MX',
      timezone: overrides.timezone ?? 'America/Mexico_City',
    });
    const key = await insertApiKey(tx, {
      accountId,
      name: 'test',
      scopes,
    });
    return {
      accountId,
      apiKey: key.api_key,
      keyId: key.api_key_id,
      ctx: {
        accountId,
        actor: { type: 'api_key', id: key.api_key_id },
        correlationId: 'test_correlation',
        scopes,
      },
    };
  });
}

// Migrate under the hook timeout, not inside the first test's timeout.
beforeAll(async () => {
  template ??= migratedTemplate();
  await template;
});

// Every test builds its own database; free each one's WASM memory once its test ends.
const open: PGlite[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((client) => client.close()));
});

/** Test-only access to storage internals. Production code must use core capabilities. */
export * as schema from './db/schema.ts';
export {
  accounts,
  connections,
  conversations,
  inboundRecords,
  messages,
  outbox,
  webhookSubscriptions,
} from './db/schema.ts';
export { withAccount, withSystem, type Tx } from './db/scope.ts';
export { decryptSecret, encryptSecret, decodeSecretsKey, decodeSecretsKeys } from './secrets.ts';
export { reencryptSecrets } from './secrets-reencrypt.ts';
export type { Handler } from './pipeline.ts';
export * from './seed/index.ts';
