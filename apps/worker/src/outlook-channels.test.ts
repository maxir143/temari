import { EventEnvelope } from '@temari/contracts';
import { newId, type Db } from '@temari/core';
import { decryptSecret, encryptSecret, schema } from '@temari/core/testing';;
import { createTestDb } from '@temari/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createOutlookOutbound } from './channels.ts';
import { drainOnce } from './drain.ts';

const ACCOUNT = '018f0000-0000-7000-8000-00000000000a';
const OTHER = '018f0000-0000-7000-8000-00000000000b';
const SECRETS_KEY = `${'a'.repeat(43)}=`;
const MAILBOX = 'Vern_Ebert31@yahoo.com';
const LEAD = 'Alexander.Rippin11@hotmail.com';
const MICROSOFT = { clientId: 'microsoft-client', clientSecret: 'microsoft-secret' };
const ACCESS_TOKEN_SECRET = 'access-token';

function response(body: unknown, status = 202): Response {
  return new Response(JSON.stringify(body), {
    status, headers: { 'content-type': 'application/json' },
  });
}

async function seed(db: Db, options: { replyable?: boolean } = {}) {
  const replyable = options.replyable !== false;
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
    id: connectionId, accountId: ACCOUNT, source: 'outlook', name: MAILBOX,
    externalRef: MAILBOX, cursor: 'https://graph.microsoft.com/v1.0/delta?$deltatoken=1',
    status: 'active',
    credentials: encryptSecret(JSON.stringify({
      access_token: ACCESS_TOKEN_SECRET, refresh_token: 'refresh-token',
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
      body: 'Hola', status: 'received', providerMessageId: 'graph-inbound-1',
      sentBy: { type: 'integration', id: 'outlook_mailbox' },
      meta: {
        message_id_header: '<alexander-1@hotmail.com>',
        ...(replyable ? { graph_message_id: 'graph-inbound-1' } : {}),
      },
    },
    {
      id: messageId, accountId: ACCOUNT, conversationId, direction: 'outbound',
      body: 'Hola, ¿qué tal?', status: 'queued',
      sentBy: { type: 'api_key', id: 'key-1' },
      meta: { subject: 'Re: Casa en Polanco' },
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

describe('Outlook outbound channel', () => {
  let db: Db;
  let row: Awaited<ReturnType<typeof seed>>;

  beforeEach(async () => {
    db = await createTestDb();
    row = await seed(db);
  });

  function sender(fetchImpl: typeof fetch) {
    return createOutlookOutbound({
      db, secretsKey: SECRETS_KEY, microsoft: MICROSOFT, fetchImpl,
    });
  }

  async function message() {
    return (await db.select().from(schema.messages))
      .find((itemRow) => itemRow.id === row.messageId)!;
  }

  it('replies through the last inbound graph id and stores no provider id', async () => {
    const mock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => response({}));
    await sender(mock as unknown as typeof fetch)(envelope(row));

    expect(await message()).toMatchObject({ status: 'sent', providerMessageId: null });
    const [url, init] = mock.mock.calls[0]!;
    expect(String(url)).toBe(
      'https://graph.microsoft.com/v1.0/me/messages/graph-inbound-1/reply',
    );
    expect(init?.headers).toMatchObject({ 'Content-Type': 'application/json' });
    expect(JSON.parse(String(init?.body))).toEqual({ comment: 'Hola, ¿qué tal?' });
  });

  it('starts a new thread through sendMail when there is no previous inbound graph id', async () => {
    db = await createTestDb();
    row = await seed(db, { replyable: false });
    const mock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => response({}));
    await sender(mock as unknown as typeof fetch)(envelope(row));

    expect(String(mock.mock.calls[0]![0])).toBe('https://graph.microsoft.com/v1.0/me/sendMail');
    expect(JSON.parse(String(mock.mock.calls[0]![1]?.body))).toEqual({
      message: {
        subject: 'Re: Casa en Polanco',
        body: { contentType: 'Text', content: 'Hola, ¿qué tal?' },
        toRecipients: [{ emailAddress: { address: LEAD } }],
      },
      saveToSentItems: true,
    });
    expect(await message()).toMatchObject({ status: 'sent', providerMessageId: null });
  });

  it('does not send a message another worker already claimed', async () => {
    const fetchImpl = vi.fn(async () => response({})) as unknown as typeof fetch;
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
    const failing = vi.fn(async () => response({ error: { code: 'activityLimitReached' } }, 503));

    await expect(drainOnce(db, {
      'temari.message.outbound_requested.v1': [sender(failing as unknown as typeof fetch)],
    })).resolves.toBe(1);

    expect((await message()).status).toBe('sending');
    const queued = (await db.select().from(schema.outbox))
      .find((item) => item.type === 'temari.message.outbound_requested.v1');
    expect(queued?.status).toBe('done');
    expect(JSON.parse(String(log.mock.calls[0]![0]))).toEqual({
      event: 'send.ambiguous', message_id: row.messageId, error_code: 'outlook 503',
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
      vi.fn(async () => response({}, 503)),
      vi.fn(async () => { throw new Error(`socket broke for ${ACCESS_TOKEN_SECRET}`); }),
    ]) {
      const fetchImpl = failing as unknown as typeof fetch;
      await expect(sender(fetchImpl)(envelope(row))).rejects.toMatchObject({
        name: 'OutlookRetryableError',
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
      event: 'send.ambiguous', message_id: row.messageId, error_code: 'outlook 0',
    });
    expect(String(log.mock.calls[0]![0])).not.toContain(ACCESS_TOKEN_SECRET);
    log.mockRestore();
  });

  it('persists the rotated refresh token before the send, even when Graph rejects it', async () => {
    db = await createTestDb();
    row = await seed(db, { replyable: false });
    // seed creates a single connection; expire it so the send path must refresh.
    // connection.link_email canonicalises the address, so use the stored canonical form.
    await db.update(schema.connections).set({
      externalRef: MAILBOX.toLowerCase(),
      credentials: encryptSecret(JSON.stringify({
        access_token: ACCESS_TOKEN_SECRET, refresh_token: 'old-refresh',
        expires_at: Date.now() - 1000,
      }), SECRETS_KEY),
    });

    const refresh = vi.fn(async (
      _input: string | URL | Request, _init?: RequestInit,
    ) => response({
      access_token: 'rotated-token', refresh_token: 'rotated-refresh', expires_in: 3600,
    }, 200));
    const send = vi.fn(async (
      _input: string | URL | Request, _init?: RequestInit,
    ) => response({ error: { code: 'invalidRequest' } }, 400));
    const fetchImpl = ((input: string | URL | Request, init?: RequestInit) => (
      String(input).includes('login.microsoftonline.com') ? refresh(input, init) : send(input, init)
    )) as unknown as typeof fetch;
    await sender(fetchImpl)(envelope(row));

    const updated = (await db.select().from(schema.connections))
      .find((itemRow) => itemRow.id === row.connectionId)!;
    expect(JSON.parse(decryptSecret(updated.credentials!, SECRETS_KEY))).toMatchObject({
      access_token: 'rotated-token', refresh_token: 'rotated-refresh',
    });
    expect(await message()).toMatchObject({ status: 'failed', error: 'outlook 400 invalidRequest' });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('fails a 4xx without echoing the provider text or the token', async () => {
    const bad = vi.fn(async () => response({
      error: { code: 'invalidRequest', message: `secret ${ACCESS_TOKEN_SECRET}` },
    }, 400));
    await sender(bad as unknown as typeof fetch)(envelope(row));

    expect(await message()).toMatchObject({
      status: 'failed', error: 'outlook 400 invalidRequest',
    });
    expect(JSON.stringify(await db.select().from(schema.messages)))
      .not.toContain(ACCESS_TOKEN_SECRET);
  });

  it('disables a revoked mailbox and skips another account or channel', async () => {
    const revoked = vi.fn(async () => response({
      error: { code: 'invalid_grant', message: ACCESS_TOKEN_SECRET },
    }, 400));
    await sender(revoked as unknown as typeof fetch)(envelope(row));
    expect(await message()).toMatchObject({ status: 'failed', error: 'outlook 400 invalid_grant' });
    const [connection] = await db.select().from(schema.connections);
    expect(connection!.status).toBe('disabled');

    const other = vi.fn(async () => response({})) as unknown as typeof fetch;
    await sender(other)(envelope(row, OTHER));
    const current = envelope(row);
    const whatsapp = EventEnvelope.parse({
      ...current, data: { ...(current.data as object), channel: 'whatsapp' },
    });
    await sender(other)(whatsapp);
    expect(other).not.toHaveBeenCalled();
  });
});
