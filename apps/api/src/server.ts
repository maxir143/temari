import { serve } from '@hono/node-server';
import { createDb, createDefaultHandlers, decodeSecretsKeys } from '@temari/core';
import { initTelemetry } from '@temari/core/telemetry';
import { createApp } from './app.ts';

const port = Number(process.env.PORT ?? '3100');

const databaseUrl = process.env.DATABASE_URL;

if (process.env.NODE_ENV === 'production' && process.env.WEBHOOK_ALLOW_PRIVATE === '1') {
  console.error('WEBHOOK_ALLOW_PRIVATE=1 is forbidden in production');
  process.exit(1);
}
if (!databaseUrl) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}

// webhook.create encrypts its one-time secret with this key, so it is always required.
if (!process.env.SECRETS_KEY) {
  console.error('SECRETS_KEY is required for webhook.create and encrypted connections');
  process.exit(1);
}
let secretsKey: ReturnType<typeof decodeSecretsKeys>;
try {
  secretsKey = decodeSecretsKeys(process.env.SECRETS_KEY, process.env.SECRETS_KEY_PREVIOUS);
} catch (error) {
  console.error(error instanceof Error ? error.message : 'invalid SECRETS_KEY');
  process.exit(1);
}

const db = createDb(databaseUrl);
const app = createApp({
  db,
  operatorKey: process.env.OPERATOR_KEY,
  handlers: createDefaultHandlers({
    secretsKey,
    allowPrivateWebhook: process.env.WEBHOOK_ALLOW_PRIVATE === '1',
  }),
});
const telemetry = initTelemetry({ service: 'temari-api' });
const server = serve({ fetch: app.fetch, port }, () => {
  console.log(`Temari API listening on port ${port}`);
});

// shortcut: core exposes Db without $client; upgrade when it exposes a close()
const postgresClient = db as unknown as { $client: { end(): Promise<void> } };

let closing = false;
function shutdown(signal: string): void {
  if (closing) return;
  closing = true;
  console.log(`Received ${signal}, shutting down`);
  server.close(async (error) => {
    let failed = Boolean(error);
    if (error) console.error('server close failed', error);
    try {
      await telemetry.shutdown();
    } catch (telemetryError) {
      failed = true;
      console.error('telemetry shutdown failed', telemetryError);
    }
    try {
      await postgresClient.$client.end();
    } catch (dbError) {
      failed = true;
      console.error('database close failed', dbError);
    }
    process.exit(failed ? 1 : 0);
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
