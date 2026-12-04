import {
  parseTwilioInbound,
  parseTwilioStatus,
  TWILIO_RESPONSE,
  verifyTwilioSignature,
} from '@temari/adapters';
import {
  CommandError,
  decryptSecret,
  executeCommand,
  findMessageByProviderId,
  loadConnectionForSource,
  newId,
  withAccount,
  type Db,
  type SecretKey,
  type SourceConnection,
} from '@temari/core';
import type { OpenAPIHono } from '@hono/zod-openapi';
import type { Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';

function isTwilioChannel(channel: string | undefined): boolean {
  return channel === 'whatsapp' || channel === 'sms';
}

/**
 * A status callback can arrive before the worker stored Twilio's SID, so our own
 * message id in the URL wins. Both lookups stay inside the connection's account
 * and only match Twilio conversations.
 */
async function findStatusMessageId(
  db: Db,
  accountId: string,
  messageId: string | null,
  providerMessageId: string,
): Promise<string | null> {
  if (messageId && z.uuid().safeParse(messageId).success) {
    const byId = await withAccount(db, accountId, async (tx) => {
      const message = await tx.query.messages.findFirst({
        where: (fields, { and, eq }) => and(
          eq(fields.id, messageId), eq(fields.accountId, accountId),
        ),
      });
      if (!message) return null;
      const conversation = await tx.query.conversations.findFirst({
        where: (fields, { and, eq }) => and(
          eq(fields.id, message.conversationId), eq(fields.accountId, accountId),
        ),
      });
      return isTwilioChannel(conversation?.channel) ? message.id : null;
    });
    if (byId) return byId;
  }

  const bySid = await findMessageByProviderId(db, accountId, providerMessageId);
  if (!bySid) return null;
  const channel = await withAccount(db, accountId, async (tx) => {
    const conversation = await tx.query.conversations.findFirst({
      where: (fields, { and, eq }) => and(
        eq(fields.id, bySid.conversationId), eq(fields.accountId, accountId),
      ),
    });
    return conversation?.channel;
  });
  return isTwilioChannel(channel) ? bySid.messageId : null;
}

const TWILIO_MAX_BODY = 64 * 1024;

export type TwilioInboundConfig = {
  publicUrl?: string;
  secretsKey?: SecretKey;
};

type Configured = { publicUrl: string; secretsKey: SecretKey };

const credentialsSchema = z.object({
  auth_token: z.string().min(1),
  whatsapp_from: z.string().optional(),
  sms_from: z.string().optional(),
});

/** Twilio signs the public URL it called, not the URL our reverse proxy saw. */
function signedUrl(c: Context, publicUrl: string): string {
  const query = new URL(c.req.url).search;
  return `${publicUrl.replace(/\/$/, '')}${c.req.path}${query}`;
}

const FORBIDDEN = { error: 'forbidden' };

/** The same 403 body for an unknown connection, a bad signature and a foreign AccountSid. */
async function verifyRequest(
  c: Context,
  db: Db,
  config: Configured,
  connectionId: string,
  form: URLSearchParams,
): Promise<SourceConnection | null> {
  const connection = await loadConnectionForSource(db, connectionId, 'twilio');
  if (!connection?.credentials) return null;
  if (form.get('AccountSid') !== connection.externalRef) return null;

  let authToken: string;
  try {
    authToken = credentialsSchema.parse(JSON.parse(decryptSecret(connection.credentials, config.secretsKey))).auth_token;
  } catch {
    return null;
  }
  const signature = verifyTwilioSignature({
    authToken,
    url: signedUrl(c, config.publicUrl),
    params: form,
    signature: c.req.header('x-twilio-signature'),
  });
  return signature ? connection : null;
}

/** Plain routes: Twilio form bodies and numbers are never logged or exposed in the OpenAPI. */
export function registerTwilioInbound(
  app: OpenAPIHono,
  db: Db,
  config: TwilioInboundConfig = {},
): void {
  const configured: Configured | null = config.publicUrl && config.secretsKey
    ? { publicUrl: config.publicUrl, secretsKey: config.secretsKey }
    : null;
  const limit = bodyLimit({
    maxSize: TWILIO_MAX_BODY,
    onError: (c) => c.json({ error: 'payload_too_large' }, 413),
  });
  const path = '/v1/inbound/twilio/:connection_id';

  app.post(`${path}/status`, limit, async (c) => {
    if (!configured) return c.json({ error: 'twilio_not_configured' }, 503);
    const form = new URLSearchParams(await c.req.text());
    const connection = await verifyRequest(c, db, configured, c.req.param('connection_id'), form);
    if (!connection) return c.json(FORBIDDEN, 403);

    const update = parseTwilioStatus(form);
    if (!update) return c.body(TWILIO_RESPONSE, 200, { 'Content-Type': 'text/xml' });
    const messageId = await findStatusMessageId(
      db, connection.accountId,
      new URL(c.req.url).searchParams.get('message_id'), update.messageSid,
    );
    if (messageId) {
      try {
        await executeCommand(db, 'message.status', {
          message_id: messageId,
          provider_message_id: update.messageSid,
          status: update.status,
          ...(update.error ? { error: update.error } : {}),
        }, {
          accountId: connection.accountId,
          actor: { type: 'integration', id: connection.connectionId },
          correlationId: c.req.header('x-request-id') ?? newId(),
        });
      } catch (error) {
        // Out-of-order callbacks and already-failed messages are acknowledged, not retried.
        if (!(error instanceof CommandError)) throw error;
      }
    }
    return c.body(TWILIO_RESPONSE, 200, { 'Content-Type': 'text/xml' });
  });

  app.post(path, limit, async (c) => {
    if (!configured) return c.json({ error: 'twilio_not_configured' }, 503);
    const form = new URLSearchParams(await c.req.text());
    const connection = await verifyRequest(c, db, configured, c.req.param('connection_id'), form);
    if (!connection) return c.json(FORBIDDEN, 403);

    const inbound = parseTwilioInbound(form);
    if (inbound) {
      await executeCommand(db, 'message.receive', {
        connection_id: connection.connectionId,
        channel: inbound.channel,
        from: inbound.from,
        body: inbound.body,
        provider_message_id: inbound.messageSid,
        received_at: new Date().toISOString(),
      }, {
        accountId: connection.accountId,
        actor: { type: 'integration', id: connection.connectionId },
        correlationId: c.req.header('x-request-id') ?? newId(),
      });
    }
    return c.body(TWILIO_RESPONSE, 200, { 'Content-Type': 'text/xml' });
  });
}
