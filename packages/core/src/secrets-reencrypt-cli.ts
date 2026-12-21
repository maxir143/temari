import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './db/schema.ts';
import { decodeSecretsKeys } from './secrets.ts';
import { reencryptSecrets } from './secrets-reencrypt.ts';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}

const client = postgres(url);
const db = drizzle(client, { schema });

try {
  const keys = decodeSecretsKeys(process.env.SECRETS_KEY, process.env.SECRETS_KEY_PREVIOUS);
  const counts = await reencryptSecrets(db, keys);
  for (const [table, count] of Object.entries(counts)) {
    console.log(`${table}: ${count} re-encrypted`);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  await client.end();
}
