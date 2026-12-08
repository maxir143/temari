import { serve } from '@hono/node-server';
import { createDb, createDefaultHandlers, decodeSecretsKey } from '@temari/core';
import { createApp } from './app.ts';
import { DEFAULT_ORIGINS } from './auth.ts';

const port = Number(process.env.PORT ?? '3100');

function webOrigins(value: string | undefined): string[] {
  const origins = (value ?? DEFAULT_ORIGINS.join(','))
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  return origins.length > 0 ? origins : [...DEFAULT_ORIGINS];
}

const databaseUrl = process.env.DATABASE_URL;

if (process.env.NODE_ENV === 'production' && process.env.WEBHOOK_ALLOW_PRIVATE === '1') {
  console.error('WEBHOOK_ALLOW_PRIVATE=1 is forbidden in production');
  process.exit(1);
}
if (process.env.NODE_ENV === 'production' && !process.env.PUBLIC_URL?.startsWith('https://')) {
  console.warn('PUBLIC_URL must be https in production; session cookies will not be Secure');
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
let secretsKey: ReturnType<typeof decodeSecretsKey>;
try {
  secretsKey = decodeSecretsKey(process.env.SECRETS_KEY);
} catch (error) {
  console.error(error instanceof Error ? error.message : 'invalid SECRETS_KEY');
  process.exit(1);
}

const db = createDb(databaseUrl);
const app = createApp({
  db,
  web: {
    origins: webOrigins(process.env.CORS_ORIGINS),
    secureCookie: Boolean(process.env.PUBLIC_URL?.startsWith('https://')),
  },
  meta: {
    appId: process.env.META_APP_ID,
    appSecret: process.env.META_APP_SECRET,
    publicUrl: process.env.PUBLIC_URL,
    verifyToken: process.env.META_VERIFY_TOKEN,
    secretsKey,
  },
  gmail: {
    clientId: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    publicUrl: process.env.PUBLIC_URL,
    secretsKey,
  },
  outlook: {
    clientId: process.env.MICROSOFT_CLIENT_ID,
    clientSecret: process.env.MICROSOFT_CLIENT_SECRET,
    publicUrl: process.env.PUBLIC_URL,
    secretsKey,
  },
  twilio: { publicUrl: process.env.PUBLIC_URL, secretsKey },
  handlers: createDefaultHandlers({
    secretsKey,
    signupAllowlist: process.env.SIGNUP_ALLOWLIST,
    allowPrivateWebhook: process.env.WEBHOOK_ALLOW_PRIVATE === '1',
  }),
});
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
