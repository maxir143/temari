import { createFakeSenders } from '@temari/adapters';
import { createDb, createDefaultHandlers, decodeSecretsKey } from '@temari/core';
import { createAssistantModelResolver } from './assistant/model.ts';
import { createHostToolsLoader } from './assistant/host-mcp.ts';
import { drainOnce } from './drain.ts';
import { createMailer } from './email.ts';
import { createMappers } from './mappers.ts';
import { createSubscribers } from './subscribers.ts';
import { initTelemetry, shutdownTelemetry } from './telemetry.ts';
import { createWaker } from './wake.ts';

const DRAIN_LOOPS = 8;

async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production' && process.env.WEBHOOK_ALLOW_PRIVATE === '1') {
    console.error('WEBHOOK_ALLOW_PRIVATE=1 is forbidden in production');
    process.exit(1);
  }
  if (process.env.NODE_ENV === 'production' && process.env.MESSAGE_SENDERS_FAKE === '1') {
    console.error('MESSAGE_SENDERS_FAKE=1 is forbidden in production');
    process.exit(1);
  }

  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is required');
    process.exit(1);
  }

  let secretsKey: ReturnType<typeof decodeSecretsKey>;
  try {
    secretsKey = decodeSecretsKey(process.env.SECRETS_KEY);
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'invalid SECRETS_KEY');
    process.exit(1);
  }

  // Console is the only mailer: there is no transactional email vendor any more.
  console.log(JSON.stringify({ event: 'mailer.configured', provider: 'console' }));

  const configured = process.env.POLL_MS;
  const pollMs = configured === undefined ? 1000 : Number(configured);
  if (!Number.isInteger(pollMs) || pollMs <= 0) {
    console.error(`POLL_MS must be a positive integer, received ${JSON.stringify(configured)}`);
    process.exit(1);
  }

  // Read once: a delivery uses the same decision as webhook.create in the API.
  const webhookAllowPrivate = process.env.WEBHOOK_ALLOW_PRIVATE === '1';

  // No hosted key or model id: each account binds a slot to its own secret and model.
  // Only the base URL stays platform config.
  const db = createDb(url);
  const handlers = createDefaultHandlers({
    secretsKey,
    allowPrivateWebhook: webhookAllowPrivate,
  });
  const assistant = {
    modelFor: createAssistantModelResolver({ db, secretsKey }),
  };
  const hostTools = createHostToolsLoader({
    db,
    secretsKey,
    allowPrivate: webhookAllowPrivate,
  });

  const subs = createSubscribers({
    db,
    mailer: createMailer(),
    mappers: createMappers(),
    // Dev-only transports: no vendor client ships yet; fakes are opt-in so a real
    // deployment fails delivery honestly instead of marking messages sent.
    senders: process.env.MESSAGE_SENDERS_FAKE === '1' ? createFakeSenders() : undefined,
    secretsKey,
    assistant: { ...assistant, handlers, hostTools },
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
    waker.wake();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);

  initTelemetry();

  // One loop per concurrent row: a slow LLM call must not block other events.
  const loops = Array.from({ length: DRAIN_LOOPS }, async () => {
    while (!stopping) {
      try {
        const processed = await drainOnce(db, subs, 1);
        if (processed === 0 && !stopping) await waker.wait(pollMs);
      } catch (error) {
        console.error(error);
        if (!stopping) await waker.wait(pollMs);
      }
    }
  });
  await Promise.all(loops);
  await shutdownTelemetry();

  // shortcut: Db hides the driver client, which is where postgres-js exposes end()
  await client.$client?.end();
  process.exit(0);
}

void main();
