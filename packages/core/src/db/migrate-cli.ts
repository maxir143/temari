import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import * as schema from './schema.ts';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}

const client = postgres(url);
const db = drizzle(client, { schema });

const sqlFile = (name: string) => readFileSync(new URL(name, import.meta.url), 'utf8');

try {
  await client.unsafe(sqlFile('./security-pre.sql'));
  await migrate(db, { migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)) });
  await client.unsafe(sqlFile('./security.sql'));
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await client.end();
}
