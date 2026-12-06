import type { CommandName } from '@temari/contracts';
import {
  buildRawMessage,
  GmailRetryableError,
  localeForCountry,
  OutlookRetryableError,
  resolveTemplate,
  sendGmailMessage,
  sendOutlookMessage,
  sendTwilioMessage,
  TEMPLATES,
  TwilioRetryableError,
  type GmailOAuthApp,
  type OutlookOAuthApp,
  type TwilioTemplates,
} from '@temari/adapters';
import {
  executeCommand,
  loadConnectionForSource,
  loadLastInboundMeta,
  readConnectionCredential,
  type Db,
  type Handler,
  type SecretKey,
} from '@temari/core';
import { accessTokenFor, isMailboxInvalidGrant, isMailboxRetryable } from './mailbox.ts';
import {
  createOutboundSender,
  type OutboundOps,
  type OutboundSendInput,
} from './outbound.ts';

const WHATSAPP_PREFIX = 'whatsapp:';

type Connection = NonNullable<Awaited<ReturnType<typeof loadConnectionForSource>>>;

export type TwilioChannelConfig = {
  db: Db;
  secretsKey?: SecretKey;
  publicUrl?: string;
  templates?: TwilioTemplates;
  fetchImpl?: typeof fetch;
  handlers?: Partial<Record<CommandName, Handler>>;
};

type Credentials = { authToken: string; whatsappFrom?: string; smsFrom?: string };

function definiteSendFailure(error: unknown): boolean {
  return (error instanceof GmailRetryableError || error instanceof OutlookRetryableError)
    && error.definiteNonAcceptance;
}

/** Keep only the status/numeric code: provider text may echo tokens, numbers or addresses. */
function logAmbiguousSend(source: string, messageId: string, error: unknown): void {
  const text = error instanceof Error ? error.message : '';
  const status = new RegExp(`^${source} (?:status )?(\\d{3})`).exec(text)?.[1] ?? '0';
  console.log(JSON.stringify({
    event: 'send.ambiguous',
    message_id: messageId,
    error_code: `${source} ${status}`,
  }));
}

function readCredentials(blob: string | null, key: SecretKey): Credentials {
  if (!blob) throw new Error('twilio connection has no credentials');
  const parsed: unknown = JSON.parse(readConnectionCredential(blob, key));
  if (!parsed || typeof parsed !== 'object'
    || typeof (parsed as { auth_token?: unknown }).auth_token !== 'string') {
    throw new Error('invalid twilio credentials');
  }
  const { auth_token, whatsapp_from, sms_from } = parsed as Record<string, unknown>;
  return {
    authToken: auth_token as string,
    ...(typeof whatsapp_from === 'string' ? { whatsappFrom: whatsapp_from } : {}),
    ...(typeof sms_from === 'string' ? { smsFrom: sms_from } : {}),
  };
}

/** Only twilio connections are handled; other channels register their own subscribers. */
export function createTwilioOutbound(config: TwilioChannelConfig) {
  const { db, secretsKey, publicUrl, templates = TEMPLATES, fetchImpl = fetch } = config;
  const key = secretsKey;
  const url = publicUrl;

  return createOutboundSender<Connection>({
    db,
    handlers: config.handlers,
    provider: {
      sources: ['twilio'],
      loadConnection: async (tx, event, accountId) => {
        const connection = await loadConnectionForSource(tx, event.connection_id, 'twilio');
        return connection?.accountId === accountId ? connection : null;
      },
      connectionId: (connection) => connection.connectionId,
      assertConfigured: () => {
        if (!key || !url) throw new Error('twilio subscription is not configured');
      },
      send: async ({ event, connection, record, ops }) => {
        const credentials = readCredentials(connection.credentials, key!);
        const sender = event.channel === 'whatsapp' ? credentials.whatsappFrom : credentials.smsFrom;
        if (!sender) {
          await ops.fail('twilio 0 sender');
          return 'failed';
        }

        const input: Parameters<typeof sendTwilioMessage>[0] = {
          accountSid: connection.externalRef ?? '',
          authToken: credentials.authToken,
          from: event.channel === 'whatsapp' ? `${WHATSAPP_PREFIX}${sender}` : sender,
          to: event.channel === 'whatsapp'
            ? `${WHATSAPP_PREFIX}${record.conversation.leadAddress}`
            : record.conversation.leadAddress,
          statusCallback: `${url!.replace(/\/$/, '')}/v1/inbound/twilio/${connection.connectionId}/status?message_id=${encodeURIComponent(record.message.id)}`,
        };

        if (record.message.templateKey) {
          try {
            const template = resolveTemplate(
              record.message.templateKey,
              localeForCountry(record.country),
              templates,
            );
            input.contentSid = template.contentSid;
            input.contentVariables = JSON.stringify(record.message.meta.template_vars ?? {});
          } catch {
            await ops.fail('twilio 0 template');
            return 'failed';
          }
        } else {
          input.body = record.message.body;
        }

        try {
          return (await sendTwilioMessage(input, fetchImpl)).sid;
        } catch (error) {
          if (error instanceof TwilioRetryableError) {
            if (error.definiteNonAcceptance) {
              await ops.requeue();
              throw error;
            }
            // The provider may have accepted it: ack the event, keep the row in sending.
            logAmbiguousSend('twilio', record.message.id, error);
            return 'unknown';
          }
          const text = error instanceof Error ? error.message : '';
          await ops.fail(/^twilio \d{3} \d+$/.test(text) ? text : 'twilio 0 failed');
          return 'failed';
        }
      },
    },
  });
}

export type SimulatedChannelConfig = {
  db: Db;
  handlers?: Partial<Record<CommandName, Handler>>;
};

/**
 * Delivery for reserved test leads: the operator reads the message in the panel.
 * No credentials, no network — the provider id makes the message status `sent`.
 */
export function createSimulatedOutbound(config: SimulatedChannelConfig) {
  const { db } = config;

  return createOutboundSender<Connection>({
    db,
    handlers: config.handlers,
    provider: {
      sources: ['simulated'],
      loadConnection: async (tx, event, accountId) => {
        const connection = await loadConnectionForSource(tx, event.connection_id, 'simulated');
        return connection?.accountId === accountId ? connection : null;
      },
      connectionId: (connection) => connection.connectionId,
      send: async ({ record }) => `sim:${record.message.id}`,
    },
  });
}

export type EmailChannelConfig = {
  db: Db;
  secretsKey?: SecretKey;
  oauth?: GmailOAuthApp;
  microsoft?: OutlookOAuthApp;
  fetchImpl?: typeof fetch;
  handlers?: Partial<Record<CommandName, Handler>>;
};

type EmailSource = 'gmail' | 'outlook';
type EmailConnection = { connection: Connection; source: EmailSource };

async function handleEmailError(
  error: unknown,
  source: EmailSource,
  ops: OutboundOps,
  messageId: string,
): Promise<'failed' | 'unknown'> {
  if (isMailboxRetryable(error)) {
    if (definiteSendFailure(error)) {
      await ops.requeue();
      throw error;
    }
    logAmbiguousSend(source, messageId, error);
    return 'unknown';
  }
  if (isMailboxInvalidGrant(error)) {
    await ops.disableConnection();
    await ops.fail(`${source} 400 invalid_grant`);
    return 'failed';
  }
  const text = error instanceof Error ? error.message : '';
  await ops.fail(new RegExp(`^${source} \\d{3}`).test(text) ? text : `${source} 0 failed`);
  return 'failed';
}

async function sendEmail(
  input: OutboundSendInput<EmailConnection>,
  config: EmailChannelConfig,
): Promise<string | undefined | 'failed' | 'unknown'> {
  const {
    accountId, connection: { connection, source }, record, ctx, ops,
  } = input;
  const { db, oauth, microsoft, secretsKey, fetchImpl = fetch } = config;

  if (!connection.externalRef) {
    await ops.fail(`${source} 0 sender`);
    return 'failed';
  }
  let access: Awaited<ReturnType<typeof accessTokenFor>>;
  try {
    access = await accessTokenFor({
      credentials: connection.credentials,
      secretsKey: secretsKey!,
      source,
      oauth,
      microsoft,
      fetchImpl,
    });
  } catch (error) {
    // No send happened yet, so a retryable token error cannot hide an accepted message.
    if (isMailboxRetryable(error)) {
      await ops.requeue();
      throw error;
    }
    return handleEmailError(error, source, ops, record.message.id);
  }
  if (access.blob) {
    await executeCommand(db, 'connection.link_email', {
      source,
      email: connection.externalRef,
      credentials: access.blob,
    }, ctx, config.handlers);
  }

  const previous = await loadLastInboundMeta(db, accountId, record.conversation.id);
  try {
    if (source === 'gmail') {
      const raw = buildRawMessage({
        from: connection.externalRef,
        to: record.conversation.leadAddress,
        subject: record.message.meta?.subject ?? '',
        body: record.message.body,
        ...(previous.message_id_header
          ? { inReplyTo: previous.message_id_header, references: previous.message_id_header }
          : {}),
        ...(previous.thread_id ? { threadId: previous.thread_id } : {}),
        now: new Date(record.message.createdAt),
      });
      return (await sendGmailMessage(raw, access.token, fetchImpl)).id;
    }
    await sendOutlookMessage({
      subject: record.message.meta?.subject ?? '',
      body: record.message.body,
      to: record.conversation.leadAddress,
      ...(previous.graph_message_id ? { replyToId: previous.graph_message_id } : {}),
    }, access.token, fetchImpl);
    return undefined;
  } catch (error) {
    return handleEmailError(error, source, ops, record.message.id);
  }
}

/** Email sends from the broker's own mailbox, replying inside the inbound thread. */
export function createEmailOutbound(config: EmailChannelConfig) {
  const { db, secretsKey, oauth, microsoft, fetchImpl = fetch } = config;

  return createOutboundSender<EmailConnection>({
    db,
    handlers: config.handlers,
    provider: {
      accepts: (event) => event.channel === 'email',
      sources: ['gmail', 'outlook'],
      loadConnection: async (tx, event, accountId) => {
        // The event carries a connection id, not a provider: look it up on both sources.
        const gmail = await loadConnectionForSource(tx, event.connection_id, 'gmail');
        const outlook = gmail ? null : await loadConnectionForSource(tx, event.connection_id, 'outlook');
        const found = gmail ?? outlook;
        if (!found || found.accountId !== accountId) return null;
        return { connection: found, source: gmail ? 'gmail' : 'outlook' };
      },
      connectionId: ({ connection }) => connection.connectionId,
      assertConfigured: () => {
        if (!secretsKey) throw new Error('email subscription is not configured');
      },
      send: (input) => sendEmail(input, config),
    },
  });
}

export const createGmailOutbound = createEmailOutbound;
export const createOutlookOutbound = createEmailOutbound;
