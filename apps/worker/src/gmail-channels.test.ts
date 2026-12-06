import { EventEnvelope } from '@temari/contracts';
import { newId, type Db } from '@temari/core';
import { encryptSecret, schema } from '@temari/core/testing';;
import { createTestDb } from '@temari/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createGmailOutbound } from './channels.ts';
import { drainOnce } from './drain.ts';

const ACCOUNT = '018f0000-0000-7000-8000-00000000000a';
const OTHER = '018f0000-0000-7000-8000-00000000000b';
const SECRETS_KEY = `${'a'.repeat(43)}=`;
const MAILBOX = 'broker@gmail.com';
const LEAD = 'ana@example.com';
const OAUTH = { clientId: 'client-id', clientSecret: 'client-secret' };

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status, headers: { 'content-type': 'application/json' },
  });
}

async function seed(db: Db) {
  const leadId = newId();
  const connectionId = newId();
  const conversationId = newId();
  const messageId = newId();
  await db.insert(schema.accounts).values([
    { id: ACCOUNT, name: 'Broker', country: 'MX', timezone: 'America/Mexico_City' },
    { id: OTHER, name: 'Other', country: 'MX', timezone: 'America/Mexico_City' },
  ]);
  await db.insert(schema.leads).values({ id: leadId, accountId: ACCOUNT });
  await db.insert(schema.leadContacts).values({
    id: newId(), accountId: ACCOUNT, leadId, kind: 'email', value: LEAD, isPrimary: true,
  });
  await db.insert(schema.connections).values({
    id: connectionId, accountId: ACCOUNT, source: 'gmail', name: MAILBOX,
    externalRef: MAILBOX, cursor: 'history-1', status: 'active',
    credentials: encryptSecret(JSON.stringify({
      access_token: 'access-token', refresh_token: 'refresh-token',
      expires_at: Date.now() + 3_600_000,
    }), SECRETS_KEY),
  });
  await db.insert(schema.conversations).values({
    id: conversationId, accountId: ACCOUNT, leadId, connectionId,
    channel: 'email', leadAddress: LEAD,
  });
  await db.insert(schema.messages).values([
    {
      id: newId(), accountId: ACCOUNT, conversationId, direction: 'inbound',
      body: 'Hola', status: 'received', providerMessageId: 'inbound-1',
      sentBy: { type: 'integration', id: 'gmail_mailbox' },
      meta: { message_id_header: '<ana-1@example.com>', thread_id: 'gmail-thread-1' },
    },
    {
      id: messageId, accountId: ACCOUNT, conversationId, direction: 'outbound',
      body: 'Hola, ¿qué tal?', status: 'queued',
      sentBy: { type: 'api_key', id: 'key-1' },
      meta: { subject: 'Re: Casa en Polanco 🌵' },
    },
  ]);
  return { connectionId, conversationId, messageId };
}

function envelope(row: Awaited<ReturnType<typeof seed>>, account = ACCOUNT): EventEnvelope {
  return EventEnvelope.parse({
    specversion: '1.0', id: newId(),
    type: 'temari.message.outbound_requested.v1',
    source: `temari/accounts/${account}`,
    subject: `message/${row.messageId}`,
    time: '2026-12-03T00:00:00.000Z',
    data: {
      message_id: row.messageId, conversation_id: row.conversationId,
      channel: 'email', connection_id: row.connectionId,
    },
    temariactor: { type: 'system', id: 'worker' },
    temaricorrelation: 'cmd_test',
  });
}

describe('Gmail outbound channel', () => {
  let db: Db;
  let row: Awaited<ReturnType<typeof seed>>;

  beforeEach(async () => {
    db = await createTestDb();
    row = await seed(db);
  });

  function sender(fetchImpl: typeof fetch) {
    return createGmailOutbound({ db, secretsKey: SECRETS_KEY, oauth: OAUTH, fetchImpl });
  }

  async function message() {
    return (await db.select().from(schema.messages))
      .find((itemRow) => itemRow.id === row.messageId)!;
  }

  it('sends an RFC 2822 reply in the existing thread and stores the gmail id', async () => {
    const mock = vi.fn(async (_url: string, _init: RequestInit) => response({ id: 'gmail-sent-1' }));
    await sender(mock as unknown as typeof fetch)(envelope(row));

    expect((await message())).toMatchObject({ status: 'sent', providerMessageId: 'gmail-sent-1' });
    const [url, init] = mock.mock.calls[0]!;
    expect(String(url)).toContain('/gmail/v1/users/me/messages/send');
    expect(init?.headers).toMatchObject({ 'Content-Type': 'application/json' });
    const sent = JSON.parse(String(init?.body)) as { raw: string; threadId: string };
    const raw = Buffer.from(sent.raw, 'base64url').toString('utf8');

    expect(sent.threadId).toBe('gmail-thread-1');
    expect(raw).toContain('In-Reply-To: <ana-1@example.com>');
    expect(raw).toContain('References: <ana-1@example.com>');
    expect(raw).toContain('From: broker@gmail.com');
    expect(raw).toContain('To: ana@example.com');
    expect(raw).toContain('Content-Type: text/plain; charset=utf-8');
    expect(raw).toContain('Subject: =?UTF-8?B?');
    const encodedBody = raw.split('\r\n\r\n')[1]!.replace(/\r\n/g, '');
    expect(Buffer.from(encodedBody, 'base64').toString('utf8')).toBe('Hola, ¿qué tal?');
    expect((await db.select().from(schema.outbox)).map((event) => event.type))
      .not.toContain('temari.message.outbound_requested.v1');
  });

  it('does not send a message another worker already claimed', async () => {
    const fetchImpl = vi.fn(async () => response({ id: 'gmail-sent-1' })) as unknown as typeof fetch;
    const send = sender(fetchImpl);
    await send(envelope(row));
    await send(envelope(row));

    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('leaves a 503 send in sending and acks the outbox event', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await db.insert(schema.outbox).values({
      id: newId(), accountId: ACCOUNT,
      type: 'temari.message.outbound_requested.v1',
      subject: `message/${row.messageId}`,
      envelope: envelope(row),
    });
    const failing = vi.fn(async () => response({}, 503)) as unknown as typeof fetch;

    await expect(drainOnce(db, {
      'temari.message.outbound_requested.v1': [sender(failing)],
    })).resolves.toBe(1);

    expect((await message()).status).toBe('sending');
    const queued = (await db.select().from(schema.outbox))
      .find((item) => item.type === 'temari.message.outbound_requested.v1');
    expect(queued?.status).toBe('done');
    expect(JSON.parse(String(log.mock.calls[0]![0]))).toEqual({
      event: 'send.ambiguous', message_id: row.messageId, error_code: 'gmail 503',
    });
    log.mockRestore();
  });

  it('requeues and rethrows a retryable token refresh failure before any send', async () => {
    await db.update(schema.connections).set({
      credentials: encryptSecret(JSON.stringify({
        access_token: ACCESS_TOKEN_SECRET, refresh_token: 'refresh-token',
        expires_at: Date.now() - 1000,
      }), SECRETS_KEY),
    });

    for (const failing of [
      vi.fn(async () => response({}, 503)) as unknown as typeof fetch,
      vi.fn(async () => { throw new Error(`socket broke for ${ACCESS_TOKEN_SECRET}`); }) as unknown as typeof fetch,
    ]) {
      await expect(sender(failing)(envelope(row))).rejects.toMatchObject({
        name: 'GmailRetryableError',
      });
      expect((await message()).status).toBe('queued');
      expect(failing).toHaveBeenCalledTimes(1);
    }
  });

  it('leaves a network-failed send in sending and acks the outbox event', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const event = envelope(row);
    await db.insert(schema.outbox).values({
      id: newId(), accountId: ACCOUNT,
      type: 'temari.message.outbound_requested.v1',
      subject: `message/${row.messageId}`,
      envelope: event,
    });
    const failing = vi.fn(async () => {
      throw new Error(`socket broke for ${ACCESS_TOKEN_SECRET}`);
    }) as unknown as typeof fetch;

    await expect(drainOnce(db, {
      'temari.message.outbound_requested.v1': [sender(failing)],
    })).resolves.toBe(1);

    expect((await message()).status).toBe('sending');
    const queued = (await db.select().from(schema.outbox))
      .find((item) => item.type === 'temari.message.outbound_requested.v1');
    expect(queued?.status).toBe('done');
    expect(JSON.parse(String(log.mock.calls[0]![0]))).toEqual({
      event: 'send.ambiguous', message_id: row.messageId, error_code: 'gmail 0',
    });
    expect(String(log.mock.calls[0]![0])).not.toContain(ACCESS_TOKEN_SECRET);
    log.mockRestore();
  });

  it('fails a 4xx without echoing the provider text or the token', async () => {
    const bad = vi.fn(async () => response({
      error: 'invalid_request', error_description: `secret ${ACCESS_TOKEN_SECRET}`,
    }, 400)) as unknown as typeof fetch;
    await sender(bad)(envelope(row));

    expect((await message())).toMatchObject({
      status: 'failed', error: 'gmail 400 invalid_request',
    });
    expect(JSON.stringify(await db.select().from(schema.messages))).not.toContain(ACCESS_TOKEN_SECRET);
  });

  it('skips events from another account or a non-gmail connection', async () => {
    const fetchImpl = vi.fn(async () => response({ id: 'gmail-sent-1' })) as unknown as typeof fetch;
    await sender(fetchImpl)(envelope(row, OTHER));
    expect(fetchImpl).not.toHaveBeenCalled();

    const current = envelope(row);
    const whatsapp = EventEnvelope.parse({
      ...current, data: { ...(current.data as object), channel: 'whatsapp' },
    });
    await sender(fetchImpl)(whatsapp);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect((await message()).status).toBe('queued');
  });
});

const ACCESS_TOKEN_SECRET = 'access-token';
