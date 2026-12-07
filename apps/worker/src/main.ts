import { createDb, createDefaultHandlers, decodeSecretsKey } from '@temari/core';
import { createEasyBrokerPoller } from './easybroker.ts';
import { createAssistantModelResolver } from './assistant/model.ts';
import { createEmailOutbound } from './channels.ts';
import { drainOnce } from './drain.ts';
import { createMailer } from './email.ts';
import { createMailboxPoller } from './mailbox.ts';
import { createMappers } from './mappers.ts';
import { createSubscribers } from './subscribers.ts';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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

  let secretsKey: ReturnType<typeof decodeSecretsKey>;
  try {
    secretsKey = decodeSecretsKey(process.env.SECRETS_KEY);
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'invalid SECRETS_KEY');
    process.exit(1);
  }

  // Dev prints mail to the worker log; staging/production must opt into Resend.
  const provider = process.env.EMAIL_PROVIDER ?? 'console';
  if (provider !== 'resend' && provider !== 'console') {
    console.error(`EMAIL_PROVIDER must be resend or console, received ${JSON.stringify(provider)}`);
    process.exit(1);
  }
  const resendApiKey = process.env.RESEND_API_KEY;
  const mailFrom = process.env.MAIL_FROM;
  if (provider === 'resend' && (!resendApiKey || !mailFrom)) {
    console.error('RESEND_API_KEY and MAIL_FROM are required when EMAIL_PROVIDER=resend');
    process.exit(1);
  }
  console.log(JSON.stringify({ event: 'mailer.configured', provider }));

  const configured = process.env.POLL_MS;
  const pollMs = configured === undefined ? 1000 : Number(configured);
  if (!Number.isInteger(pollMs) || pollMs <= 0) {
    console.error(`POLL_MS must be a positive integer, received ${JSON.stringify(configured)}`);
    process.exit(1);
  }

  const configuredMailPoll = process.env.MAIL_POLL_MS;
  const mailPollMs = configuredMailPoll === undefined ? 60_000 : Number(configuredMailPoll);
  if (!Number.isInteger(mailPollMs) || mailPollMs <= 0) {
    console.error(`MAIL_POLL_MS must be a positive integer, received ${JSON.stringify(configuredMailPoll)}`);
    process.exit(1);
  }

  const configuredEasyBrokerPoll = process.env.EASYBROKER_POLL_MS;
  const easyBrokerPollMs = configuredEasyBrokerPoll === undefined
    ? 3_600_000 : Number(configuredEasyBrokerPoll);
  if (!Number.isInteger(easyBrokerPollMs) || easyBrokerPollMs <= 0) {
    console.error(`EASYBROKER_POLL_MS must be a positive integer, received ${JSON.stringify(configuredEasyBrokerPoll)}`);
    process.exit(1);
  }
  const easyBrokerLeaseSeconds = Math.floor(easyBrokerPollMs / 1000);
  if (easyBrokerLeaseSeconds < 1 || easyBrokerLeaseSeconds > 86_400) {
    console.error(`EASYBROKER_POLL_MS must be from 1000 to 86400999, received ${JSON.stringify(configuredEasyBrokerPoll)}`);
    process.exit(1);
  }

  // Read once: a delivery uses the same decision as webhook.create in the API.
  const webhookAllowPrivate = process.env.WEBHOOK_ALLOW_PRIVATE === '1';

  const googleOAuth = process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
    ? {
      clientId: process.env.GOOGLE_CLIENT_ID,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET,
      redirectUri: `${(process.env.PUBLIC_URL ?? '').replace(/\/$/, '')}/v1/connect/gmail/callback`,
    }
    : undefined;

  const microsoftOAuth = process.env.MICROSOFT_CLIENT_ID && process.env.MICROSOFT_CLIENT_SECRET
    ? {
      clientId: process.env.MICROSOFT_CLIENT_ID,
      clientSecret: process.env.MICROSOFT_CLIENT_SECRET,
      redirectUri: `${(process.env.PUBLIC_URL ?? '').replace(/\/$/, '')}/v1/connect/outlook/callback`,
    }
    : undefined;

  // Only local e2e may override this; production keeps Twilio's real API.
  const twilioApiBase = process.env.TWILIO_API_BASE ?? 'https://api.twilio.com';
  const twilioFetch: typeof fetch = (input, init) => {
    const target = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (twilioApiBase !== 'https://api.twilio.com' && target.startsWith('https://api.twilio.com/')) {
      const apiUrl = new URL(target);
      return fetch(new URL(`${apiUrl.pathname}${apiUrl.search}${apiUrl.hash}`, twilioApiBase), init);
    }
    return fetch(input, init);
  };

  // No hosted key or model id: each account binds a slot to its own secret and model.
  // Only the base URL stays platform config.
  const db = createDb(url);
  const handlers = createDefaultHandlers({
    secretsKey,
    signupAllowlist: process.env.SIGNUP_ALLOWLIST,
    allowPrivateWebhook: webhookAllowPrivate,
  });
  const assistant = {
    modelFor: createAssistantModelResolver({
      db,
      baseUrl: process.env.OPENAI_BASE_URL,
      secretsKey,
    }),
  };

  const subs = createSubscribers({
    db,
    mailer: createMailer({ provider, from: mailFrom, resendApiKey }),
    mappers: createMappers({ db, secretsKey, fetchImpl: fetch }),
    secretsKey,
    publicUrl: process.env.PUBLIC_URL,
    fetchImpl: twilioFetch,
    assistant: { ...assistant, handlers },
    webhook: { allowPrivate: webhookAllowPrivate },
    handlers,
  });
  // Email is registered here, not in subscribers.ts: no shared file edits between ITERs.
  subs['temari.message.outbound_requested.v1'] = [
    ...(subs['temari.message.outbound_requested.v1'] ?? []),
    createEmailOutbound({ db, secretsKey, oauth: googleOAuth, microsoft: microsoftOAuth, handlers }),
  ];
  const mailbox = createMailboxPoller({
    db, secretsKey, oauth: googleOAuth, microsoft: microsoftOAuth, minIntervalMs: mailPollMs,
    handlers,
  });
  const easyBroker = createEasyBrokerPoller({
    db, secretsKey, fetchImpl: twilioFetch, handlers, leaseSeconds: easyBrokerLeaseSeconds,
  });

  let stopping = false;
  process.on('SIGTERM', () => {
    stopping = true;
  });
  process.on('SIGINT', () => {
    stopping = true;
  });

  const EASYBROKER_SCHEDULE_MS = 60_000;
  const EASYBROKER_CONCURRENCY = 2;
  let lastMailPoll = 0;
  let lastEasyBrokerSchedule = 0;
  // Wake often; each connection's lease decides when it is actually due.
  const easyBrokerWork = new Set<Promise<void>>();
  while (!stopping) {
    try {
      const now = Date.now();
      if (now - lastMailPoll >= mailPollMs) {
        await mailbox.pollOnce(now);
        lastMailPoll = now;
      }
      if (now - lastEasyBrokerSchedule >= EASYBROKER_SCHEDULE_MS) {
        lastEasyBrokerSchedule = now;
        for (let i = easyBrokerWork.size; i < EASYBROKER_CONCURRENCY; i += 1) {
          const work = (async () => {
            try {
              await easyBroker.pollOnce(now);
            } catch (error) {
              console.error(error);
            }
          })();
          easyBrokerWork.add(work);
          void work.finally(() => easyBrokerWork.delete(work));
        }
      }
      const processed = await drainOnce(db, subs);
      if (processed === 0 && !stopping) {
        await sleep(Math.min(pollMs, Math.max(1, mailPollMs - (Date.now() - lastMailPoll))));
      }
    } catch (error) {
      console.error(error);
      if (!stopping) await sleep(pollMs);
    }
  }

  // Bounded shutdown: a slow vendor cannot hold the worker forever after SIGTERM.
  if (easyBrokerWork.size > 0) {
    await Promise.race([
      Promise.allSettled([...easyBrokerWork]),
      new Promise((resolve) => setTimeout(resolve, 5000)),
    ]);
  }

  // shortcut: Db hides the driver client, which is where postgres-js exposes end()
  await (db as typeof db & { $client?: { end(): Promise<void> } }).$client?.end();
  process.exit(0);
}

void main();
