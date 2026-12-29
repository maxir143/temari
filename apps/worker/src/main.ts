import { createDb, createDefaultHandlers, decodeSecretsKeys } from '@temari/core';
import { log } from '@temari/core/telemetry';
import { createAssistantModelResolver } from './assistant/model.ts';
import { createHostToolsLoader } from './assistant/host-mcp.ts';
import { mediaPolicyFromEnv } from './assistant/media-fetch.ts';
import { drainOnce } from './drain.ts';
import { startHealthServer } from './health.ts';
import { createSubscribers } from './subscribers.ts';
import { initTelemetry } from './telemetry.ts';
import { createWaker } from './wake.ts';

// A chat hold keeps one loop for up to 30s; keep webhooks and other leads moving.
const DRAIN_LOOPS = 32;

async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production' && process.env.WEBHOOK_ALLOW_PRIVATE === '1') {
    console.error('WEBHOOK_ALLOW_PRIVATE=1 is forbidden in production');
    process.exit(1);
  }

  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is required');
    process.exit(1);
  }

  let secretsKey: ReturnType<typeof decodeSecretsKeys>;
  try {
    secretsKey = decodeSecretsKeys(process.env.SECRETS_KEY, process.env.SECRETS_KEY_PREVIOUS);
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'invalid SECRETS_KEY');
    process.exit(1);
  }

  const configured = process.env.POLL_MS;
  const pollMs = configured === undefined ? 1000 : Number(configured);
  if (!Number.isInteger(pollMs) || pollMs <= 0) {
    console.error(`POLL_MS must be a positive integer, received ${JSON.stringify(configured)}`);
    process.exit(1);
  }

  const healthConfigured = process.env.WORKER_HEALTH_PORT;
  const healthPort = healthConfigured === undefined ? undefined : Number(healthConfigured);
  if (healthPort !== undefined && (!Number.isInteger(healthPort) || healthPort <= 0)) {
    console.error(`WORKER_HEALTH_PORT must be a positive integer, received ${JSON.stringify(healthConfigured)}`);
    process.exit(1);
  }

  // Read once: a delivery uses the same decision as webhook.create in the API.
  const webhookAllowPrivate = process.env.WEBHOOK_ALLOW_PRIVATE === '1';

  let mediaPolicy: ReturnType<typeof mediaPolicyFromEnv>;
  try {
    mediaPolicy = mediaPolicyFromEnv(process.env);
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'invalid MEDIA_ALLOWED_DOMAINS');
    process.exit(1);
  }

  // No hosted key or model id: each account binds a slot to its own secret and model.
  // Only the base URL stays platform config.
  const db = createDb(url);
  const handlers = createDefaultHandlers({
    secretsKey,
    allowPrivateWebhook: webhookAllowPrivate,
  });
  const modelFor = createAssistantModelResolver({ db, secretsKey });
  const assistant = { modelFor };
  const hostTools = createHostToolsLoader({
    db,
    secretsKey,
    allowPrivate: webhookAllowPrivate,
  });

  const shutdown = new AbortController();
  const subs = createSubscribers({
    db,
    secretsKey,
    assistant: {
      ...assistant,
      handlers,
      hostTools,
      media: { policy: mediaPolicy, secretsKey, modelFor },
      signal: shutdown.signal,
    },
    webhook: { allowPrivate: webhookAllowPrivate },
    handlers,
  });

  const waker = createWaker();
  const client = db as typeof db & {
    $client?: {
      end(): Promise<void>;
      listen(channel: string, onNotify: () => void): Promise<unknown>;
    };
  };
  await client.$client?.listen('temari_outbox', () => waker.wake());

  let stopping = false;
  const stop = () => {
    stopping = true;
    shutdown.abort();
    waker.wake();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);

  const healthServer = healthPort === undefined ? undefined : startHealthServer(healthPort, async () => {
    if (stopping) return false;
    try {
      await db.execute('select 1');
      return true;
    } catch {
      return false;
    }
  });

  const telemetry = initTelemetry();

  // One loop per concurrent row: a slow LLM call must not block other events.
  const loops = Array.from({ length: DRAIN_LOOPS }, async () => {
    while (!stopping) {
      try {
        const processed = await drainOnce(db, subs, 1);
        if (processed === 0 && !stopping) await waker.wait(pollMs);
      } catch (error) {
        log('error', 'drain.error', {
          message: error instanceof Error ? error.message : String(error),
        });
        if (!stopping) await waker.wait(pollMs);
      }
    }
  });
  await Promise.all(loops);
  await telemetry.shutdown();

  if (healthServer) {
    await new Promise<void>((resolve) => healthServer.close(() => resolve()));
  }

  // shortcut: Db hides the driver client, which is where postgres-js exposes end()
  await client.$client?.end();
  process.exit(0);
}

void main();
