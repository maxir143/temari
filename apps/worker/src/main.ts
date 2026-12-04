import { createDb, decodeSecretsKey } from '@temari/core';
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
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is required');
    process.exit(1);
  }

  const secretsKey = decodeSecretsKey(process.env.SECRETS_KEY);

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

  // Only the smoke profile overrides this; production keeps Twilio's real API.
  const twilioApiBase = process.env.TWILIO_API_BASE ?? 'https://api.twilio.com';
  const twilioFetch: typeof fetch = (input, init) => {
    const target = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (twilioApiBase !== 'https://api.twilio.com' && target.startsWith('https://api.twilio.com/')) {
      const apiUrl = new URL(target);
      return fetch(new URL(`${apiUrl.pathname}${apiUrl.search}${apiUrl.hash}`, twilioApiBase), init);
    }
    return fetch(input, init);
  };

  // No platform key exists: each account supplies its own through assistant_key.set.
  // The model id and base URL are platform config; only the key is per account.
  const assistantModelId = process.env.ASSISTANT_MODEL;
  const db = createDb(url);
  const assistant = assistantModelId
    ? {
      modelFor: createAssistantModelResolver({
        db,
        modelId: assistantModelId,
        baseUrl: process.env.OPENAI_BASE_URL,
        secretsKey,
      }),
    }
    : undefined;
  if (!assistant) console.log(JSON.stringify({ event: 'assistant.disabled' }));

  const subs = createSubscribers({
    db,
    mailer: createMailer({ provider, from: mailFrom, resendApiKey }),
    mappers: createMappers({ db, secretsKey, fetchImpl: fetch }),
    secretsKey,
    publicUrl: process.env.PUBLIC_URL,
    fetchImpl: twilioFetch,
    assistant,
    webhook: { allowPrivate: webhookAllowPrivate },
  });
  // Email is registered here, not in subscribers.ts: no shared file edits between ITERs.
  subs['temari.message.outbound_requested.v1'] = [
    ...(subs['temari.message.outbound_requested.v1'] ?? []),
    createEmailOutbound({ db, secretsKey, oauth: googleOAuth, microsoft: microsoftOAuth }),
  ];
  const mailbox = createMailboxPoller({
    db, secretsKey, oauth: googleOAuth, microsoft: microsoftOAuth, minIntervalMs: mailPollMs,
  });

  let stopping = false;
  process.on('SIGTERM', () => {
    stopping = true;
  });
  process.on('SIGINT', () => {
    stopping = true;
  });

  let lastMailPoll = 0;
  while (!stopping) {
    try {
      const now = Date.now();
      if (now - lastMailPoll >= mailPollMs) {
        await mailbox.pollOnce(now);
        lastMailPoll = now;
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

  // shortcut: Db hides the driver client, which is where postgres-js exposes end()
  await (db as typeof db & { $client?: { end(): Promise<void> } }).$client?.end();
  process.exit(0);
}

void main();
