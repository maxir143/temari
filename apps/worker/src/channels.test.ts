import { EventEnvelope } from '@temari/contracts';
import { executeCommand, newId, type Db } from '@temari/core';
import { decryptSecret, encryptSecret, schema } from '@temari/core/testing';;
import { createTestDb } from '@temari/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTwilioOutbound } from './channels.ts';
import { drainOnce } from './drain.ts';
import { OutcomeUnknown } from './outbound.ts';
import { createSubscribers } from './subscribers.ts';

const accountId = '018f0000-0000-7000-8000-00000000000a';
const otherAccountId = '018f0000-0000-7000-8000-00000000000b';
const accountSid = 'AC00000000000000000000000000000000';
const authToken = 'twilio-auth-token-secret';
const secretsKey = 'a'.repeat(43) + '=';
const publicUrl = 'https://temari.local/';
const sid = 'SM0123456789abcdef0123456789abcdef';
const phone = '+529287659907';
const whatsappFrom = '+528101925847';

type Seed = { connectionId: string; conversationId: string; messageId: string };

async function seed(
  db: Db,
  options: {
    country?: string;
    templateKey?: string | null;
    templateVars?: Record<string, string>;
    body?: string;
    channel?: 'whatsapp' | 'sms';
  } = {},
): Promise<Seed> {
  const channel = options.channel ?? 'whatsapp';
  await db.insert(schema.accounts).values([
    { id: accountId, name: 'Test broker', country: options.country ?? 'MX', timezone: 'America/Mexico_City' },
    { id: otherAccountId, name: 'Other broker', country: 'MX', timezone: 'America/Mexico_City' },
  ]);
  const leadId = newId();
  const connectionId = newId();
  const conversationId = newId();
  const messageId = newId();
  await db.insert(schema.leads).values({ id: leadId, accountId });
  await db.insert(schema.leadContacts).values({
    id: newId(), accountId, leadId, kind: 'phone', value: phone, isPrimary: true,
  });
  await db.insert(schema.connections).values({
    id: connectionId,
    accountId,
    source: 'twilio',
    name: 'Twilio',
    externalRef: accountSid,
    credentials: encryptSecret(JSON.stringify({
      auth_token: authToken,
      whatsapp_from: whatsappFrom,
      sms_from: '+528189201439',
    }), secretsKey),
    status: 'active',
  });
  await db.insert(schema.conversations).values({
    id: conversationId,
    accountId,
    leadId,
    connectionId,
    channel,
    leadAddress: phone,
    lastInboundAt: new Date('2026-12-01T00:00:00.000Z'),
  });
  await db.insert(schema.messages).values({
    id: messageId,
    accountId,
    conversationId,
    direction: 'outbound',
    body: options.body ?? 'Hola',
    templateKey: options.templateKey ?? null,
    ...(options.templateVars ? { meta: { template_vars: options.templateVars } } : {}),
    status: 'queued',
    sentBy: { type: 'api_key', id: 'key_test' },
  });
  return { connectionId, conversationId, messageId };
}

function envelope(row: Seed, sourceAccount = accountId): EventEnvelope {
  return EventEnvelope.parse({
    specversion: '1.0',
    id: newId(),
    type: 'temari.message.outbound_requested.v1',
    source: `temari/accounts/${sourceAccount}`,
    subject: `message/${row.messageId}`,
    time: '2026-12-03T00:00:00.000Z',
    data: {
      message_id: row.messageId,
      conversation_id: row.conversationId,
      channel: 'whatsapp',
      connection_id: row.connectionId,
    },
    temariactor: { type: 'system', id: 'worker' },
    temaricorrelation: 'cmd_test',
  });
}

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

describe('Twilio outbound channel', () => {
  let db: Db;
  let row: Seed;

  beforeEach(async () => {
    db = await createTestDb();
    row = await seed(db);
  });

  function sender(fetchImpl: typeof fetch, templates = {}) {
    return createTwilioOutbound({ db, secretsKey, publicUrl, templates, fetchImpl });
  }

  it('sends the message with basic auth and stores the provider sid', async () => {
    const mock = vi.fn(async (_url: string, _init: RequestInit) => response({ sid }));
    await sender(mock as unknown as typeof fetch)(envelope(row));

    const [message] = await db.select().from(schema.messages);
    expect(message).toMatchObject({ status: 'sent', providerMessageId: sid });
    const [url, init] = mock.mock.calls[0]!;
    expect(String(url)).toBe(
      `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`,
    );
    expect(init?.headers).toMatchObject({
      Authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`,
    });
    const form = new URLSearchParams(String(init?.body));
    expect(Object.fromEntries(form)).toEqual({
      From: `whatsapp:${whatsappFrom}`,
      To: `whatsapp:${phone}`,
      StatusCallback: `https://temari.local/v1/inbound/twilio/${row.connectionId}/status?message_id=${row.messageId}`,
      Body: 'Hola',
    });
    const events = await db.select().from(schema.outbox);
    expect(events.map((event) => event.type)).toContain('temari.message.status_changed.v1');
  });

  it('is registered as a subscriber for outbound requests', async () => {
    const send = vi.fn(async () => response({ sid })) as unknown as typeof fetch;
    const subscribers = createSubscribers({
      db,
      mailer: { send: vi.fn() },
      mappers: {},
      secretsKey,
      publicUrl,
      fetchImpl: send,
    });

    await subscribers['temari.message.outbound_requested.v1']?.[0]!(envelope(row));

    expect(send).toHaveBeenCalledTimes(1);
    const [message] = await db.select().from(schema.messages);
    expect(message?.status).toBe('sent');
  });

  it('does not send when the message is no longer queued', async () => {
    const send = vi.fn(async () => response({ sid })) as unknown as typeof fetch;
    await sender(send)(envelope(row));
    await sender(send)(envelope(row));

    expect(send).toHaveBeenCalledTimes(1);
    expect(await db.select().from(schema.messages)).toHaveLength(1);
  });

  it('skips without sending when another worker already claimed the message', async () => {
    const { claimed } = await executeCommand(db, 'message.dispatch', { message_id: row.messageId }, {
      accountId,
      actor: { type: 'integration', id: 'other-worker' },
      correlationId: 'test_claim',
    }) as { claimed: boolean };
    expect(claimed).toBe(true);
    const send = vi.fn(async () => response({ sid })) as unknown as typeof fetch;

    await sender(send)(envelope(row));

    expect(send).not.toHaveBeenCalled();
    const [message] = await db.select().from(schema.messages);
    expect(message?.status).toBe('sending');
  });

  it('requeues a 503 and sends once on the outbox retry', async () => {
    const failing = vi.fn(async () => response({}, 503)) as unknown as typeof fetch;
    await expect(sender(failing)(envelope(row)))
      .rejects.toMatchObject({ name: 'TwilioRetryableError' });

    const [before] = await db.select().from(schema.messages);
    expect(before?.status).toBe('queued');

    const retry = vi.fn(async () => response({ sid })) as unknown as typeof fetch;
    await sender(retry)(envelope(row));

    expect(retry).toHaveBeenCalledTimes(1);
    const [message] = await db.select().from(schema.messages);
    expect(message).toMatchObject({ status: 'sent', providerMessageId: sid });
  });

  it('keeps a 500 in sending and fails a numeric-code 4xx with provider text hidden', async () => {
    for (const status of [429, 503]) {
      db = await createTestDb();
      row = await seed(db);
      const send = async () => response({}, status);
      await expect(sender(send as unknown as typeof fetch)(envelope(row)))
        .rejects.toMatchObject({ name: 'TwilioRetryableError' });
      const [message] = await db.select().from(schema.messages);
      expect(message?.status).toBe('queued');
    }

    db = await createTestDb();
    row = await seed(db);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const ambiguous = async () => response({}, 500);
    // Drain acks the event and counts a lane failure on OutcomeUnknown (docs/architecture.md D8).
    await expect(sender(ambiguous as unknown as typeof fetch)(envelope(row)))
      .rejects.toBeInstanceOf(OutcomeUnknown);
    expect((await db.select().from(schema.messages))[0]?.status).toBe('sending');
    expect(JSON.parse(String(log.mock.calls[0]![0]))).toEqual({
      event: 'send.ambiguous', message_id: row.messageId, error_code: 'twilio 500',
    });
    log.mockRestore();

    db = await createTestDb();
    row = await seed(db);
    const bad = async () => response({
      code: 30007,
      message: `bad token ${authToken} to ${phone}`,
    }, 400);
    await sender(bad as unknown as typeof fetch)(envelope(row));

    const [message] = await db.select().from(schema.messages);
    expect(message).toMatchObject({ status: 'failed', error: 'twilio 400 30007' });
    expect(JSON.stringify(message)).not.toContain(authToken);
  }, 20_000);

  it('leaves a network-failed send in sending and acks the outbox event', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const event = envelope(row);
    await db.insert(schema.outbox).values({
      id: newId(), accountId,
      type: 'temari.message.outbound_requested.v1',
      subject: `message/${row.messageId}`,
      envelope: event,
    });
    const failing = vi.fn(async () => {
      throw new Error(`socket broke for ${authToken}`);
    }) as unknown as typeof fetch;

    await expect(drainOnce(db, {
      'temari.message.outbound_requested.v1': [sender(failing)],
    })).resolves.toBe(1);

    expect((await db.select().from(schema.messages))[0]?.status).toBe('sending');
    const queued = (await db.select().from(schema.outbox))
      .find((item) => item.type === 'temari.message.outbound_requested.v1');
    expect(queued?.status).toBe('done');
    expect(JSON.parse(String(log.mock.calls[0]![0]))).toEqual({
      event: 'send.ambiguous', message_id: row.messageId, error_code: 'twilio 0',
    });
    expect(String(log.mock.calls[0]![0])).not.toContain(authToken);
    log.mockRestore();
  });

  it('uses ContentSid for a template outside the WhatsApp window', async () => {
    db = await createTestDb();
    row = await seed(db, { templateKey: 'welcome_v1' });
    const mock = vi.fn(async (_url: string, _init: RequestInit) => response({ sid }));
    const templates = { welcome_v1: { 'es-MX': { contentSid: 'HX123' } } } as const;

    await sender(mock as unknown as typeof fetch, templates)(envelope(row));

    const form = new URLSearchParams(String(mock.mock.calls[0]![1]?.body));
    expect(form.get('ContentSid')).toBe('HX123');
    expect(form.get('ContentVariables')).toBe('{}');
    expect(form.has('Body')).toBe(false);
    const [message] = await db.select().from(schema.messages);
    expect(message?.status).toBe('sent');
  });

  it('passes stored template variables as ContentVariables', async () => {
    db = await createTestDb();
    row = await seed(db, { templateKey: 'welcome_v1', templateVars: { '1': 'Ana' } });
    const mock = vi.fn(async (_url: string, _init: RequestInit) => response({ sid }));
    const templates = { welcome_v1: { 'es-MX': { contentSid: 'HX123' } } } as const;

    await sender(mock as unknown as typeof fetch, templates)(envelope(row));

    const form = new URLSearchParams(String(mock.mock.calls[0]![1]?.body));
    expect(form.get('ContentVariables')).toBe('{"1":"Ana"}');
    expect(form.get('ContentSid')).toBe('HX123');
  });

  it('fails a template with no locale instead of retrying', async () => {
    db = await createTestDb();
    row = await seed(db, { templateKey: 'welcome_v1' });
    const send = vi.fn(async () => response({ sid })) as unknown as typeof fetch;

    await sender(send)(envelope(row));

    expect(send).not.toHaveBeenCalled();
    const [message] = await db.select().from(schema.messages);
    expect(message).toMatchObject({ status: 'failed', error: 'twilio 0 template' });
  });

  it('ignores an event from another account', async () => {
    const send = vi.fn(async () => response({ sid })) as unknown as typeof fetch;
    await sender(send)(envelope(row, otherAccountId));

    expect(send).not.toHaveBeenCalled();
    const [message] = await db.select().from(schema.messages);
    expect(message?.status).toBe('queued');
  });

  it('fails the queued message when its connection was disabled', async () => {
    await db.update(schema.connections).set({ status: 'disabled' });
    const send = vi.fn() as unknown as typeof fetch;
    await sender(send)(envelope(row));

    expect(send).not.toHaveBeenCalled();
    const [message] = await db.select().from(schema.messages);
    expect(message).toMatchObject({ status: 'failed', error: 'connection_disabled' });
  });

  it('leaves the message alone when the disabled connection belongs to another provider', async () => {
    await db.update(schema.connections).set({ status: 'disabled', source: 'gmail' });
    await sender(vi.fn() as unknown as typeof fetch)(envelope(row));

    const [message] = await db.select().from(schema.messages);
    expect(message?.status).toBe('queued');
  });

  it('stores a decryptable credentials blob', async () => {
    const [connection] = await db.select().from(schema.connections);
    expect(JSON.parse(decryptSecret(connection!.credentials!, secretsKey))).toEqual({
      auth_token: authToken,
      whatsapp_from: whatsappFrom,
      sms_from: '+528189201439',
    });
  });
});
