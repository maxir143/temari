import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { TWILIO_RESPONSE } from '@temari/adapters';
import { newId } from '@temari/core';
import { encryptSecret, schema } from '@temari/core/testing';;
import { createTestDb } from '@temari/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app.ts';

const accountId = '018f0000-0000-7000-8000-00000000000a';
const otherAccountId = '018f0000-0000-7000-8000-00000000000b';
const connectionId = '018f0000-0000-7000-8000-00000000000c';
const accountSid = 'AC00000000000000000000000000000000';
const authToken = 'twilio-auth-token-secret';
const secretsKey = 'a'.repeat(43) + '=';
const publicUrl = 'https://temari.local';

const inboundForm = JSON.parse(
  readFileSync(
    new URL('../../../packages/adapters/src/twilio/fixtures/inbound.json', import.meta.url),
    'utf8',
  ),
) as Record<string, string>;
const statusForm = JSON.parse(
  readFileSync(
    new URL('../../../packages/adapters/src/twilio/fixtures/status.json', import.meta.url),
    'utf8',
  ),
) as Record<string, string>;

function signature(url: string, form: Record<string, string>, token = authToken): string {
  const base = url + Object.keys(form).sort().map((key) => `${key}${form[key]}`).join('');
  return createHmac('sha1', token).update(base).digest('base64');
}

describe('Twilio inbound', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: ReturnType<typeof createApp>;

  beforeEach(async () => {
    db = await createTestDb();
    app = createApp({ db, twilio: { publicUrl, secretsKey } });
    await db.insert(schema.accounts).values({
      id: accountId,
      name: 'Test broker',
      country: 'MX',
      timezone: 'America/Mexico_City',
    });
    await db.insert(schema.connections).values({
      id: connectionId,
      accountId,
      source: 'twilio',
      name: 'Twilio',
      externalRef: accountSid,
      credentials: encryptSecret(JSON.stringify({
        auth_token: authToken,
        whatsapp_from: '+528101925847',
        sms_from: '+528189201439',
      }), secretsKey),
      status: 'active',
    });
  });

  afterEach(() => vi.restoreAllMocks());

  function post(path: string, form: Record<string, string>, token = authToken) {
    const url = new URL(path, publicUrl).toString();
    return app.request(path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Twilio-Signature': signature(url, form, token),
      },
      body: new URLSearchParams(form).toString(),
    });
  }

  function inboundPath(): string {
    return `/v1/inbound/twilio/${connectionId}`;
  }

  function statusPath(): string {
    return `${inboundPath()}/status`;
  }

  it('stores a signed WhatsApp reply and its conversation', async () => {
    const response = await post(inboundPath(), inboundForm);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/xml');
    expect(await response.text()).toBe(TWILIO_RESPONSE);

    const [message] = await db.select().from(schema.messages);
    expect(message).toMatchObject({
      accountId,
      direction: 'inbound',
      body: 'Hola, sigo interesado',
      status: 'received',
      providerMessageId: inboundForm.MessageSid,
    });
    const [conversation] = await db.select().from(schema.conversations);
    expect(conversation).toMatchObject({
      accountId,
      connectionId,
      channel: 'whatsapp',
      leadAddress: '+529287659907',
      lastInboundAt: expect.any(Date),
    });
    expect(await db.select().from(schema.leads)).toHaveLength(1);
    const received = (await db.select().from(schema.outbox))
      .filter((row) => row.type === 'temari.message.received.v1');
    expect(received).toHaveLength(1);
    expect(received[0]?.envelope.temariactor).toEqual({ type: 'integration', id: connectionId });
  });

  it('stores SMS without the whatsapp prefix and deduplicates a repeated sid', async () => {
    const sms = { ...inboundForm, From: '+529287659907' };
    const first = await post(inboundPath(), sms);
    const second = await post(inboundPath(), sms);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const conversations = await db.select().from(schema.conversations);
    expect(conversations).toHaveLength(1);
    expect(conversations[0]?.channel).toBe('sms');
    const messages = await db.select().from(schema.messages);
    expect(messages).toHaveLength(1);
    const received = (await db.select().from(schema.outbox))
      .filter((row) => row.type === 'temari.message.received.v1');
    expect(received).toHaveLength(1);
    expect(received[0]?.envelope.data).toMatchObject({
      message_id: messages[0]?.id,
      conversation_id: conversations[0]?.id,
    });
  });

  it('signs the URL including its query string', async () => {
    const path = `${inboundPath()}?foo=1&bar=2`;
    const response = await post(path, inboundForm);
    expect(response.status).toBe(200);
    expect(await db.select().from(schema.messages)).toHaveLength(1);
  });

  it('signs the URL including a PUBLIC_URL path prefix', async () => {
    const prefixedUrl = 'https://host/app';
    const prefixedApp = createApp({ db, twilio: { publicUrl: prefixedUrl, secretsKey } });
    const path = `${inboundPath()}?foo=1&bar=2`;
    const response = await prefixedApp.request(path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Twilio-Signature': signature(`${prefixedUrl}${path}`, inboundForm),
      },
      body: new URLSearchParams(inboundForm).toString(),
    });

    expect(response.status).toBe(200);
    expect(await db.select().from(schema.messages)).toHaveLength(1);
  });

  it('returns the same 403 for a bad signature, an unknown connection and a foreign AccountSid', async () => {
    const bad = await post(inboundPath(), inboundForm, 'wrong-token');
    const unknown = await post('/v1/inbound/twilio/018f0000-0000-7000-8000-000000000099', inboundForm);
    const foreign = await post(inboundPath(), {
      ...inboundForm,
      AccountSid: 'AC00000000000000000000000000000001',
    });

    for (const response of [bad, unknown, foreign]) {
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: 'forbidden' });
    }
    expect(await db.select().from(schema.messages)).toEqual([]);
  });

  it('moves an outbound message forward on a signed status callback and ignores unknown sids', async () => {
    const leadId = newId();
    const conversationId = newId();
    const messageId = newId();
    await db.insert(schema.leads).values({ id: leadId, accountId });
    await db.insert(schema.leadContacts).values({
      id: newId(), accountId, leadId, kind: 'phone', value: '+529287659907', isPrimary: true,
    });
    await db.insert(schema.conversations).values({
      id: conversationId, accountId, leadId, connectionId,
      channel: 'whatsapp', leadAddress: '+529287659907',
    });
    await db.insert(schema.messages).values({
      id: messageId, accountId, conversationId, direction: 'outbound', body: 'Hola',
      status: 'sent', providerMessageId: statusForm.MessageSid,
      sentBy: { type: 'integration', id: connectionId },
    });

    const response = await post(statusPath(), statusForm);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(TWILIO_RESPONSE);
    const [message] = await db.select().from(schema.messages);
    expect(message?.status).toBe('delivered');

    const unknown = await post(statusPath(), {
      ...statusForm,
      MessageSid: 'SMffffffffffffffffffffffffffffffff',
    });
    expect(unknown.status).toBe(200);
    expect(await db.select().from(schema.messages)).toHaveLength(1);
    expect((await db.select().from(schema.outbox))
      .filter((row) => row.type === 'temari.message.status_changed.v1')).toHaveLength(1);
  });

  it('applies an early status callback by message_id and stores the sid for later ones', async () => {
    const leadId = newId();
    const conversationId = newId();
    const messageId = newId();
    await db.insert(schema.leads).values({ id: leadId, accountId });
    await db.insert(schema.conversations).values({
      id: conversationId, accountId, leadId, connectionId,
      channel: 'whatsapp', leadAddress: '+529287659907',
    });
    await db.insert(schema.messages).values({
      id: messageId, accountId, conversationId, direction: 'outbound', body: 'Hola',
      status: 'sent', sentBy: { type: 'integration', id: connectionId },
    });

    const early = await post(`${statusPath()}?message_id=${messageId}`, statusForm);
    expect(early.status).toBe(200);
    expect(await early.text()).toBe(TWILIO_RESPONSE);
    expect((await db.select().from(schema.messages))[0]).toMatchObject({
      status: 'delivered', providerMessageId: statusForm.MessageSid,
    });

    // Once the sid is stored the same callback without the query still matches.
    const later = await post(statusPath(), { ...statusForm, MessageStatus: 'read' });
    expect(later.status).toBe(200);
    expect((await db.select().from(schema.messages))[0]?.status).toBe('read');
  });

  it('signs the message_id query on the status callback URL', async () => {
    const leadId = newId();
    const conversationId = newId();
    const messageId = newId();
    await db.insert(schema.leads).values({ id: leadId, accountId });
    await db.insert(schema.conversations).values({
      id: conversationId, accountId, leadId, connectionId,
      channel: 'sms', leadAddress: '+529287659907',
    });
    await db.insert(schema.messages).values({
      id: messageId, accountId, conversationId, direction: 'outbound', body: 'Hola',
      status: 'sent', sentBy: { type: 'integration', id: connectionId },
    });
    const path = `${statusPath()}?message_id=${messageId}`;

    const unsignedQuery = await app.request(path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Twilio-Signature': signature(`${publicUrl}${statusPath()}`, statusForm),
      },
      body: new URLSearchParams(statusForm).toString(),
    });
    expect(unsignedQuery.status).toBe(403);
    expect((await db.select().from(schema.messages))[0]?.status).toBe('sent');

    expect((await post(path, statusForm)).status).toBe(200);
    expect((await db.select().from(schema.messages))[0]?.status).toBe('delivered');
  });

  it('ignores a message_id from another account or an email conversation', async () => {
    await db.insert(schema.accounts).values({
      id: otherAccountId, name: 'Other broker', country: 'MX',
      timezone: 'America/Mexico_City',
    });
    const foreignLead = newId();
    const foreignConversation = newId();
    const foreignMessage = newId();
    await db.insert(schema.leads).values({ id: foreignLead, accountId: otherAccountId });
    await db.insert(schema.conversations).values({
      id: foreignConversation, accountId: otherAccountId, leadId: foreignLead,
      connectionId, channel: 'whatsapp', leadAddress: '+529287659908',
    });
    await db.insert(schema.messages).values({
      id: foreignMessage, accountId: otherAccountId, conversationId: foreignConversation,
      direction: 'outbound', body: 'Hola', status: 'sent',
      providerMessageId: statusForm.MessageSid,
      sentBy: { type: 'integration', id: connectionId },
    });

    const emailLead = newId();
    const emailConversation = newId();
    const emailMessage = newId();
    await db.insert(schema.leads).values({ id: emailLead, accountId });
    await db.insert(schema.conversations).values({
      id: emailConversation, accountId, leadId: emailLead, connectionId,
      channel: 'email', leadAddress: 'broker@example.com',
    });
    await db.insert(schema.messages).values({
      id: emailMessage, accountId, conversationId: emailConversation,
      direction: 'outbound', body: 'Hola', status: 'sent',
      providerMessageId: statusForm.MessageSid,
      sentBy: { type: 'integration', id: connectionId },
    });

    expect((await post(`${statusPath()}?message_id=${foreignMessage}`, statusForm)).status).toBe(200);
    expect((await post(`${statusPath()}?message_id=${emailMessage}`, statusForm)).status).toBe(200);
    expect((await db.select().from(schema.messages)).map((row) => row.status))
      .toEqual(['sent', 'sent']);
    expect((await db.select().from(schema.outbox))
      .filter((row) => row.type === 'temari.message.status_changed.v1')).toEqual([]);
  });

  it('rejects an unsigned or oversized request before writing anything', async () => {
    const missing = await app.request(inboundPath(), {
      method: 'POST',
      body: new URLSearchParams(inboundForm).toString(),
    });
    expect(missing.status).toBe(403);

    const large = await app.request(inboundPath(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'Body=' + 'x'.repeat(64 * 1024 + 1),
    });
    expect(large.status).toBe(413);
    expect(await db.select().from(schema.messages)).toEqual([]);
  });

  it('does not log bodies or tokens', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => undefined));
    try {
      await post(inboundPath(), inboundForm);
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
    const logged = spies.flatMap((spy) => spy.mock.calls.map((call) => JSON.stringify(call))).join(' ');
    expect(logged).not.toContain(authToken);
    expect(logged).not.toContain(inboundForm.Body);
  });
});
