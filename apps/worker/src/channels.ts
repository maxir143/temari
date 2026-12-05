import {
  buildRawMessage,
  localeForCountry,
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
import { messageOutboundRequestedV1, type EventEnvelope } from '@temari/contracts';
import {
  readConnectionCredential,
  executeCommand,
  loadConnectionForSource,
  loadLastInboundMeta,
  loadOutboundMessage,
  type Db,
  type SecretKey,
} from '@temari/core';
import { accessTokenFor, isMailboxInvalidGrant, isMailboxRetryable } from './mailbox.ts';

const WHATSAPP_PREFIX = 'whatsapp:';

export type TwilioChannelConfig = {
  db: Db;
  secretsKey?: SecretKey;
  publicUrl?: string;
  templates?: TwilioTemplates;
  fetchImpl?: typeof fetch;
};

type Credentials = { authToken: string; whatsappFrom?: string; smsFrom?: string };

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

function accountFromSource(source: string): string | null {
  return /^temari\/accounts\/([^/]+)$/.exec(source)?.[1] ?? null;
}

/** Only twilio connections are handled; other channels register their own subscribers. */
export function createTwilioOutbound(config: TwilioChannelConfig) {
  const { db, secretsKey, publicUrl, templates = TEMPLATES, fetchImpl = fetch } = config;

  return async (envelope: EventEnvelope): Promise<void> => {
    const event = messageOutboundRequestedV1.data.parse(envelope.data);
    const accountId = accountFromSource(envelope.source);
    if (!accountId) throw new Error('outbound event has no account');
    const connection = await loadConnectionForSource(db, event.connection_id, 'twilio');
    if (!connection || connection.accountId !== accountId) return;
    if (!secretsKey || !publicUrl) throw new Error('twilio subscription is not configured');

    const record = await loadOutboundMessage(
      db, accountId, event.message_id, event.conversation_id,
    );
    if (!record) throw new Error('outbound message not found');
    const { message, conversation, country } = record;
    if (message.direction !== 'outbound') return;

    const ctx = {
      accountId,
      actor: { type: 'integration' as const, id: connection.connectionId },
      correlationId: envelope.id,
    };
    // at-most-once: a crash after the provider call and before message.status leaves the row in sending; never resend automatically
    const { claimed } = await executeCommand(
      db, 'message.dispatch', { message_id: message.id }, ctx,
    ) as { claimed: boolean };
    if (!claimed) return;
    const fail = async (error: string): Promise<void> => {
      await executeCommand(db, 'message.status', {
        message_id: message.id,
        status: 'failed',
        error,
      }, ctx);
    };

    const credentials = readCredentials(connection.credentials, secretsKey);
    const sender = event.channel === 'whatsapp' ? credentials.whatsappFrom : credentials.smsFrom;
    if (!sender) {
      await fail('twilio 0 sender');
      return;
    }

    const input: Parameters<typeof sendTwilioMessage>[0] = {
      accountSid: connection.externalRef ?? '',
      authToken: credentials.authToken,
      from: event.channel === 'whatsapp' ? `${WHATSAPP_PREFIX}${sender}` : sender,
      to: event.channel === 'whatsapp'
        ? `${WHATSAPP_PREFIX}${conversation.leadAddress}`
        : conversation.leadAddress,
      statusCallback: `${publicUrl.replace(/\/$/, '')}/v1/inbound/twilio/${connection.connectionId}/status?message_id=${encodeURIComponent(message.id)}`,
    };

    if (message.templateKey) {
      try {
        const template = resolveTemplate(message.templateKey, localeForCountry(country), templates);
        input.contentSid = template.contentSid;
        input.contentVariables = JSON.stringify(message.meta.template_vars ?? {});
      } catch {
        await fail('twilio 0 template');
        return;
      }
    } else {
      input.body = message.body;
    }

    let sid: string;
    try {
      sid = (await sendTwilioMessage(input, fetchImpl)).sid;
    } catch (error) {
      if (error instanceof TwilioRetryableError) {
        await executeCommand(db, 'message.requeue', { message_id: message.id }, ctx);
        throw error;
      }
      const text = error instanceof Error ? error.message : '';
      await fail(/^twilio \d{3} \d+$/.test(text) ? text : 'twilio 0 failed');
      return;
    }

    await executeCommand(db, 'message.status', {
      message_id: message.id,
      status: 'sent',
      provider_message_id: sid,
    }, ctx);
  };
}

export type EmailChannelConfig = {
  db: Db;
  secretsKey?: SecretKey;
  oauth?: GmailOAuthApp;
  microsoft?: OutlookOAuthApp;
  fetchImpl?: typeof fetch;
};

/** Email sends from the broker's own mailbox, replying inside the inbound thread. */
export function createEmailOutbound(config: EmailChannelConfig) {
  const { db, secretsKey, oauth, microsoft, fetchImpl = fetch } = config;

  return async (envelope: EventEnvelope): Promise<void> => {
    const event = messageOutboundRequestedV1.data.parse(envelope.data);
    if (event.channel !== 'email') return;
    const accountId = accountFromSource(envelope.source);
    if (!accountId) throw new Error('outbound event has no account');

    // The event carries a connection id, not a provider: look it up on both sources.
    const gmail = await loadConnectionForSource(db, event.connection_id, 'gmail');
    const outlook = gmail ? null : await loadConnectionForSource(db, event.connection_id, 'outlook');
    const connection = gmail ?? outlook;
    if (!connection || connection.accountId !== accountId) return;
    const source = gmail ? 'gmail' : 'outlook';
    if (!secretsKey) throw new Error('email subscription is not configured');

    const record = await loadOutboundMessage(
      db, accountId, event.message_id, event.conversation_id,
    );
    if (!record) throw new Error('outbound message not found');
    const { message, conversation } = record;
    if (message.direction !== 'outbound') return;

    const ctx = {
      accountId,
      actor: { type: 'integration' as const, id: connection.connectionId },
      correlationId: envelope.id,
    };
    // at-most-once: a crash after the provider call leaves the row in sending; never resend
    const { claimed } = await executeCommand(
      db, 'message.dispatch', { message_id: message.id }, ctx,
    ) as { claimed: boolean };
    if (!claimed) return;
    const fail = async (error: string): Promise<void> => {
      await executeCommand(db, 'message.status', {
        message_id: message.id,
        status: 'failed',
        error,
      }, ctx);
    };
    const handleError = async (error: unknown): Promise<void> => {
      if (isMailboxRetryable(error)) {
        await executeCommand(db, 'message.requeue', { message_id: message.id }, ctx);
        throw error;
      }
      if (isMailboxInvalidGrant(error)) {
        await executeCommand(db, 'connection.disable', {
          connection_id: connection.connectionId,
        }, ctx);
        await fail(`${source} 400 invalid_grant`);
        return;
      }
      const text = error instanceof Error ? error.message : '';
      await fail(new RegExp(`^${source} \\d{3}`).test(text) ? text : `${source} 0 failed`);
    };

    if (!connection.externalRef) {
      await fail(`${source} 0 sender`);
      return;
    }
    let access: Awaited<ReturnType<typeof accessTokenFor>>;
    try {
      access = await accessTokenFor({
        credentials: connection.credentials,
        secretsKey,
        source,
        oauth,
        microsoft,
        fetchImpl,
      });
    } catch (error) {
      await handleError(error);
      return;
    }
    if (access.blob) {
      await executeCommand(db, 'connection.link_email', {
        source,
        email: connection.externalRef,
        credentials: access.blob,
      }, ctx);
    }

    const previous = await loadLastInboundMeta(db, accountId, conversation.id);
    let providerMessageId: string | undefined;
    try {
      if (source === 'gmail') {
        const raw = buildRawMessage({
          from: connection.externalRef,
          to: conversation.leadAddress,
          subject: message.meta?.subject ?? '',
          body: message.body,
          ...(previous.message_id_header
            ? { inReplyTo: previous.message_id_header, references: previous.message_id_header }
            : {}),
          ...(previous.thread_id ? { threadId: previous.thread_id } : {}),
          now: new Date(message.createdAt),
        });
        providerMessageId = (await sendGmailMessage(raw, access.token, fetchImpl)).id;
      } else {
        await sendOutlookMessage({
          subject: message.meta?.subject ?? '',
          body: message.body,
          to: conversation.leadAddress,
          ...(previous.graph_message_id ? { replyToId: previous.graph_message_id } : {}),
        }, access.token, fetchImpl);
      }
    } catch (error) {
      await handleError(error);
      return;
    }

    await executeCommand(db, 'message.status', {
      message_id: message.id,
      status: 'sent',
      ...(providerMessageId ? { provider_message_id: providerMessageId } : {}),
    }, ctx);
  };
}

export const createGmailOutbound = createEmailOutbound;
export const createOutlookOutbound = createEmailOutbound;
