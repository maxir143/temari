import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { Db } from './db/client.ts';
import * as schema from './db/schema.ts';

export async function createTestDb(): Promise<Db> {
  // Test-only key: direct callers of executeCommand use the configured default handlers.
  process.env.SECRETS_KEY ??= Buffer.alloc(32, 7).toString('base64');
  // The lead search migration creates pg_trgm; PGlite ships it as a contrib
  // bundle that must be registered before migrate() runs.
  const client = new PGlite({ extensions: { pg_trgm } });
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)) });
  return db;
}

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
export { decryptSecret, encryptSecret, decodeSecretsKey } from './secrets.ts';
export type { Handler } from './pipeline.ts';
