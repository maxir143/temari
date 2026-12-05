import { readFileSync } from 'node:fs';
import { executeCommand, newId, type CommandContext, type Db } from '@temari/core';
import { decryptSecret, encryptSecret, schema } from '@temari/core/testing';;
import { createTestDb } from '@temari/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMailboxPoller } from './mailbox.ts';

const ACCOUNT = '018f0000-0000-7000-8000-00000000000a';
const SECRETS_KEY = `${'a'.repeat(43)}=`;
const MAILBOX = 'broker@gmail.com';
const LEAD_EMAIL = 'ana@example.com';
const OTHER_EMAIL = 'unknown@example.com';
const DELETED_MESSAGE_ID = 'deleted-message-id';
const OAUTH = { clientId: 'client-id', clientSecret: 'client-secret' };
const plain = JSON.parse(readFileSync(
  new URL('../../../packages/adapters/src/gmail/fixtures/message-plain.json', import.meta.url), 'utf8',
));

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status, headers: { 'content-type': 'application/json' },
  });
}

async function seed(db: Db, options: { expiresAt?: number; cursor?: string | null } = {}) {
  const leadId = newId();
  const connectionId = newId();
  await db.insert(schema.accounts).values({
    id: ACCOUNT, name: 'Broker', country: 'MX', timezone: 'America/Mexico_City',
  });
  await db.insert(schema.leads).values({ id: leadId, accountId: ACCOUNT });
  await db.insert(schema.leadContacts).values({
    id: newId(), accountId: ACCOUNT, leadId, kind: 'email', value: LEAD_EMAIL, isPrimary: true,
  });
  await db.insert(schema.connections).values({
    id: connectionId,
    accountId: ACCOUNT,
    source: 'gmail',
    name: MAILBOX,
    externalRef: MAILBOX,
    cursor: options.cursor === undefined ? 'history-1' : options.cursor,
    credentials: encryptSecret(JSON.stringify({
      access_token: 'access-token',
      refresh_token: 'refresh-token',
      expires_at: options.expiresAt ?? Date.now() + 3_600_000,
    }), SECRETS_KEY),
    status: 'active',
  });
  return connectionId;
}

type FetchOptions = {
  sender?: string;
  historyStatus?: number;
  deletedMessage?: boolean;
  tokenStatus?: number;
  tokenBody?: unknown;
};

function fakeFetch(options: FetchOptions = {}) {
  return vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('oauth2.googleapis.com/token')) {
      return response(options.tokenBody ?? {
        access_token: 'refreshed-token', refresh_token: 'new-refresh', expires_in: 3600,
      }, options.tokenStatus ?? 200);
    }
    if (url.includes('/profile')) return response({ emailAddress: MAILBOX, historyId: 'history-9' });
    if (url.includes('/history')) {
      if (options.historyStatus) return response({}, options.historyStatus);
      return response({
        historyId: 'history-2',
        history: [{ messagesAdded: [
          { message: { id: plain.id } },
          ...(options.deletedMessage ? [{ message: { id: DELETED_MESSAGE_ID } }] : []),
        ] }],
      });
    }
    if (url.includes(`/messages/${DELETED_MESSAGE_ID}`)) return response({}, 404);
    if (url.includes(`/messages/${plain.id}`)) {
      return response({
        ...plain,
        payload: {
          ...plain.payload,
          headers: plain.payload.headers.map((header: { name: string; value: string }) =>
            header.name === 'From'
              ? { name: 'From', value: options.sender ?? LEAD_EMAIL }
              : header),
        },
      });
    }
    throw new Error('unexpected Gmail call');
  }) as unknown as typeof fetch;
}

function accountContext(): CommandContext {
  return {
    accountId: ACCOUNT,
    actor: { type: 'integration', id: 'test' },
    correlationId: newId(),
  };
}

function systemContext(): CommandContext {
  return {
    accountId: null,
    actor: { type: 'system', id: 'test' },
    correlationId: newId(),
  };
}

describe('Gmail mailbox poller', () => {
  let db: Db;
  let connectionId: string;

  beforeEach(async () => {
    db = await createTestDb();
    connectionId = await seed(db);
  });

  function poller(fetchImpl: typeof fetch, log = vi.fn()) {
    return {
      log,
      poll: createMailboxPoller({ db, secretsKey: SECRETS_KEY, oauth: OAUTH, fetchImpl, log }),
    };
  }

  async function connection() {
    const [row] = await db.select().from(schema.connections);
    return row!;
  }

  it('stores a lead message with channel email, receipts and the advanced cursor', async () => {
    const { poll } = poller(fakeFetch());

    expect(await poll.pollOnce()).toBe(1);

    const [message] = await db.select().from(schema.messages);
    expect(message).toMatchObject({
      direction: 'inbound',
      body: 'Hola, ¿qué tal?',
      providerMessageId: plain.id,
      status: 'received',
      meta: {
        subject: 'Re: Casa en Polanco',
        message_id_header: '<ana-1@example.com>',
        thread_id: 'gmail-thread-1',
      },
    });
    const [conversation] = await db.select().from(schema.conversations);
    expect(conversation).toMatchObject({
      channel: 'email', leadAddress: LEAD_EMAIL, connectionId,
      lastInboundAt: new Date('2025-12-03T22:13:20.000Z'),
    });
    expect((await connection()).cursor).toBe('history-2');
  });

  it('skips an unknown sender without storing or logging it', async () => {
    const log = vi.fn();
    const { poll } = poller(fakeFetch({ sender: OTHER_EMAIL }), log);

    await poll.pollOnce();

    expect(await db.select().from(schema.messages)).toEqual([]);
    expect(await db.select().from(schema.conversations)).toEqual([]);
    expect(JSON.stringify(log.mock.calls)).not.toContain(OTHER_EMAIL);
    expect(JSON.stringify(log.mock.calls)).not.toContain(plain.id);
    expect((await connection()).cursor).toBe('history-2');
  });

  it('stores a repeated history message only once', async () => {
    const { poll } = poller(fakeFetch());

    await poll.pollOnce();
    await poll.pollOnce();

    expect(await db.select().from(schema.messages)).toHaveLength(1);
  });

  it('skips a message deleted after history listed it and still advances the cursor', async () => {
    const { poll } = poller(fakeFetch({ deletedMessage: true }));

    expect(await poll.pollOnce()).toBe(1);

    expect(await db.select().from(schema.messages)).toHaveLength(1);
    expect((await connection()).cursor).toBe('history-2');
  });

  it('resets an expired cursor from the profile and logs only the event', async () => {
    const log = vi.fn();
    const { poll } = poller(fakeFetch({ historyStatus: 404 }), log);

    await poll.pollOnce();

    expect((await connection()).cursor).toBe('history-9');
    expect(JSON.stringify(log.mock.calls)).toContain('gmail_cursor_reset');
    expect(await db.select().from(schema.messages)).toEqual([]);
  });

  it('keeps the cursor on a retryable provider failure', async () => {
    const { poll } = poller(fakeFetch({ historyStatus: 500 }));

    await poll.pollOnce();

    expect((await connection()).cursor).toBe('history-1');
    expect(await db.select().from(schema.messages)).toEqual([]);
  });

  it('refreshes an expired token and stores the new encrypted credentials', async () => {
    db = await createTestDb();
    connectionId = await seed(db, { expiresAt: Date.now() - 1000, cursor: 'history-4' });
    const { poll } = poller(fakeFetch());

    await poll.pollOnce();

    const row = await connection();
    expect(JSON.parse(decryptSecret(row.credentials!, SECRETS_KEY))).toMatchObject({
      access_token: 'refreshed-token', refresh_token: 'new-refresh',
    });
    expect(row.cursor).toBe('history-2');
    expect(await db.select().from(schema.messages)).toHaveLength(1);
  });

  it('disables a mailbox whose grant was revoked', async () => {
    db = await createTestDb();
    connectionId = await seed(db, { expiresAt: Date.now() - 1000 });
    const { poll } = poller(fakeFetch({
      tokenStatus: 400, tokenBody: { error: 'invalid_grant' },
    }));

    await poll.pollOnce();

    expect((await connection()).status).toBe('disabled');
    expect((await connection()).cursor).toBe('history-1');
    expect(await db.select().from(schema.messages)).toEqual([]);
  });

  it('leases one mailbox at a time and polls it again only after the lease expires', async () => {
    const fetchImpl = fakeFetch();
    const options = { db, secretsKey: SECRETS_KEY, oauth: OAUTH, fetchImpl };
    const first = createMailboxPoller({ ...options, owner: 'worker-1' });
    const second = createMailboxPoller({ ...options, owner: 'worker-2' });

    expect(await first.pollOnce()).toBe(1);
    // Another worker holds the mailbox: the lease is real, not a test stub.
    const held = await executeCommand(
      db, 'connection.lease_mailbox', { owner: 'worker-3' }, systemContext(),
    );
    expect(held).toMatchObject({ connection_id: connectionId, account_id: ACCOUNT });
    expect(await second.pollOnce()).toBe(0);

    await db.update(schema.connections).set({ leasedUntil: new Date(Date.now() - 1000) });
    expect((await connection()).leaseOwner).toBe('worker-3');
    expect(await second.pollOnce()).toBe(1);
    expect((await connection()).leaseOwner).toBeNull();
    expect(await db.select().from(schema.messages)).toHaveLength(1);
  });

  it('refuses a cursor commit from the wrong owner or after the cursor moved', async () => {
    const owner = 'worker-1';
    const lease = await executeCommand(
      db, 'connection.lease_mailbox', { owner }, systemContext(),
    ) as { cursor: string | null } | null;
    expect(lease).toMatchObject({ cursor: 'history-1' });

    expect(await executeCommand(db, 'connection.set_cursor', {
      connection_id: connectionId, owner: 'worker-2',
      expected_cursor: lease!.cursor, cursor: 'history-3',
    }, accountContext())).toEqual({ updated: false });

    await db.update(schema.connections).set({ cursor: 'history-moved' });
    expect(await executeCommand(db, 'connection.set_cursor', {
      connection_id: connectionId, owner,
      expected_cursor: lease!.cursor, cursor: 'history-3',
    }, accountContext())).toEqual({ updated: false });
    expect((await connection()).cursor).toBe('history-moved');
  });

  it('logs a lost lease instead of committing a moved cursor', async () => {
    const log = vi.fn();
    const base = fakeFetch();
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const result = await base(input, init);
      if (String(input).includes('/history')) {
        await db.update(schema.connections).set({ cursor: 'history-moved' });
      }
      return result;
    }) as unknown as typeof fetch;
    const poll = createMailboxPoller({
      db, secretsKey: SECRETS_KEY, oauth: OAUTH, fetchImpl, owner: 'worker-1', log,
    });

    await poll.pollOnce();

    expect((await connection()).cursor).toBe('history-moved');
    expect(JSON.stringify(log.mock.calls)).toContain('mailbox_lease_lost');
  });

  it('keeps a disabled connection disabled when a token refresh stores credentials', async () => {
    await db.update(schema.connections).set({ status: 'disabled' });
    const credentials = encryptSecret('new-credentials', SECRETS_KEY);
    await executeCommand(db, 'connection.link_email', {
      email: MAILBOX, credentials,
    }, accountContext());

    expect((await connection()).status).toBe('disabled');
    expect((await connection()).credentials).toBe(credentials);
  });
});

const OUTLOOK_MAILBOX = 'vern_ebert31@yahoo.com';
const OUTLOOK_LEAD = 'Alexander.Rippin11@hotmail.com';
const OUTLOOK_MESSAGE = 'AAMkAGV4YW1wbGUtbWVzc2FnZS0x';
const CONNECT_TIME = '2026-12-01T00:00:00.000Z';
const DELTA_LINK = 'https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=next-page';
const MICROSOFT = { clientId: 'microsoft-client', clientSecret: 'microsoft-secret' };

function outlookFixture(name: string): unknown {
  return JSON.parse(readFileSync(
    new URL(`../../../packages/adapters/src/outlook/fixtures/${name}`, import.meta.url), 'utf8',
  ));
}

type OutlookFetchOptions = {
  sender?: string;
  deltaStatus?: number;
  tokenStatus?: number;
  tokenBody?: unknown;
};

function fakeOutlookFetch(options: OutlookFetchOptions = {}) {
  return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('login.microsoftonline.com')) {
      return response(options.tokenBody ?? {
        access_token: 'rotated-token', refresh_token: 'rotated-refresh', expires_in: 3600,
      }, options.tokenStatus ?? 200);
    }
    if (url.includes('mailFolders/inbox/messages/delta')) {
      if (options.deltaStatus) return response({}, options.deltaStatus);
      const first = outlookFixture('delta-first.json') as {
        value: Array<{ from?: { emailAddress?: { address?: string } } }>;
      };
      if (options.sender) first.value[0]!.from!.emailAddress!.address = options.sender;
      const nextPage = url.includes('deltatoken') || url.includes('skiptoken');
      return response(nextPage ? outlookFixture('delta-final.json') : first);
    }
    if (url.includes('/v1.0/me?')) return response(outlookFixture('profile.json'));
    throw new Error('unexpected Outlook call');
  }) as unknown as typeof fetch;
}

async function seedOutlook(
  db: Db,
  options: { expiresAt?: number; cursor?: string | null } = {},
): Promise<string> {
  await db.insert(schema.accounts).values({
    id: ACCOUNT, name: 'Broker', country: 'MX', timezone: 'America/Mexico_City',
  }).onConflictDoNothing();
  const leadId = newId();
  await db.insert(schema.leads).values({ id: leadId, accountId: ACCOUNT }).onConflictDoNothing();
  await db.insert(schema.leadContacts).values({
    id: newId(), accountId: ACCOUNT, leadId,
    kind: 'email', value: OUTLOOK_LEAD.toLowerCase(), isPrimary: true,
  }).onConflictDoNothing();
  const connectionId = newId();
  await db.insert(schema.connections).values({
    id: connectionId, accountId: ACCOUNT, source: 'outlook', name: OUTLOOK_MAILBOX,
    externalRef: OUTLOOK_MAILBOX,
    cursor: options.cursor === undefined ? CONNECT_TIME : options.cursor,
    credentials: encryptSecret(JSON.stringify({
      access_token: 'access-token', refresh_token: 'refresh-token',
      expires_at: options.expiresAt ?? Date.now() + 3_600_000,
    }), SECRETS_KEY),
    status: 'active',
  });
  return connectionId;
}

describe('Outlook mailbox poller', () => {
  let db: Db;
  let connectionId: string;

  async function setup(options: { expiresAt?: number; cursor?: string | null } = {}) {
    db = await createTestDb();
    connectionId = await seedOutlook(db, options);
  }

  async function connection() {
    const rows = await db.select().from(schema.connections);
    return rows.find((row) => row.id === connectionId)!;
  }

  function poller(fetchImpl: typeof fetch, log = vi.fn()) {
    return createMailboxPoller({
      db, secretsKey: SECRETS_KEY, microsoft: MICROSOFT, fetchImpl, log, owner: 'outlook-worker',
    });
  }

  it('stores a lead message with graph receipts, skips removed items and stores the deltaLink', async () => {
    await setup();
    const fetchImpl = fakeOutlookFetch();
    await poller(fetchImpl).pollOnce();

    const [message] = await db.select().from(schema.messages);
    expect(message).toMatchObject({
      direction: 'inbound',
      body: 'Hola, ¿qué tal?',
      providerMessageId: OUTLOOK_MESSAGE,
      status: 'received',
      meta: {
        subject: 'Re: Casa en Polanco',
        message_id_header: '<alexander-1@hotmail.com>',
        thread_id: 'conversation-1',
        graph_message_id: OUTLOOK_MESSAGE,
      },
    });
    const [conversation] = await db.select().from(schema.conversations);
    expect(conversation).toMatchObject({
      channel: 'email', leadAddress: OUTLOOK_LEAD.toLowerCase(), connectionId,
      lastInboundAt: new Date('2026-12-03T01:31:27.701Z'),
    });
    expect((await connection()).cursor).toBe(DELTA_LINK);

    await poller(fetchImpl).pollOnce();
    expect(await db.select().from(schema.messages)).toHaveLength(1);
    expect((await connection()).cursor).toBe(DELTA_LINK);
  });

  it('filters the first sync by connect time and asks Graph for text bodies', async () => {
    await setup();
    const fetchImpl = fakeOutlookFetch();
    const mock = vi.mocked(fetchImpl);
    await poller(fetchImpl).pollOnce();

    const [url, init] = mock.mock.calls[0]!;
    const parsed = new URL(String(url));
    expect(parsed.origin + parsed.pathname).toBe(
      'https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta',
    );
    expect(parsed.searchParams.get('$filter')).toBe(`receivedDateTime ge ${CONNECT_TIME}`);
    expect(parsed.searchParams.get('$select')).toBe(
      'from,subject,body,internetMessageId,conversationId,receivedDateTime',
    );
    expect(init?.headers).toMatchObject({ Prefer: 'outlook.body-content-type="text"' });
  });

  it('skips an unknown sender without storing or logging it', async () => {
    await setup();
    const log = vi.fn();
    const fetchImpl = fakeOutlookFetch({ sender: 'unknown@example.com' });
    await poller(fetchImpl, log).pollOnce();

    expect(await db.select().from(schema.messages)).toEqual([]);
    expect(await db.select().from(schema.conversations)).toEqual([]);
    expect(JSON.stringify(log.mock.calls)).not.toContain('unknown@example.com');
    expect(JSON.stringify(log.mock.calls)).not.toContain(OUTLOOK_MESSAGE);
    expect((await connection()).cursor).toBe(DELTA_LINK);
  });

  it('resets an expired delta cursor from now and logs only the event', async () => {
    await setup();
    const log = vi.fn();
    await poller(fakeOutlookFetch({ deltaStatus: 410 }), log).pollOnce();

    expect((await connection()).cursor).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(JSON.stringify(log.mock.calls)).toContain('outlook_cursor_reset');
    expect(await db.select().from(schema.messages)).toEqual([]);
  });

  it('keeps the cursor on a retryable failure and disables a revoked grant', async () => {
    await setup();
    await poller(fakeOutlookFetch({ deltaStatus: 429 })).pollOnce();
    expect((await connection()).cursor).toBe(CONNECT_TIME);

    await setup({ expiresAt: Date.now() - 1000 });
    await poller(fakeOutlookFetch({
      tokenStatus: 400, tokenBody: { error: { code: 'invalid_grant' } },
    })).pollOnce();
    expect((await connection()).status).toBe('disabled');
    expect((await connection()).cursor).toBe(CONNECT_TIME);
    expect(await db.select().from(schema.messages)).toEqual([]);
  }, 20_000);

  it('stores the rotated refresh token when an Outlook token expires', async () => {
    await setup({ expiresAt: Date.now() - 1000 });
    const log = vi.fn();
    await poller(fakeOutlookFetch(), log).pollOnce();
    expect(log.mock.calls).toEqual([]);

    expect(JSON.parse(decryptSecret((await connection()).credentials!, SECRETS_KEY)))
      .toMatchObject({ access_token: 'rotated-token', refresh_token: 'rotated-refresh' });
    expect(await db.select().from(schema.messages)).toHaveLength(1);
  });

  it('leases Outlook and Gmail with one lease and polls both in turn', async () => {
    db = await createTestDb();
    await seed(db);
    const outlookId = await seedOutlook(db);
    const fetchImpl = ((input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      return url.includes('graph.microsoft.com') || url.includes('login.microsoftonline.com')
        ? fakeOutlookFetch()(input, init)
        : fakeFetch()(input, init);
    }) as unknown as typeof fetch;

    expect(await createMailboxPoller({
      db, secretsKey: SECRETS_KEY, oauth: OAUTH, microsoft: MICROSOFT, fetchImpl,
    }).pollOnce()).toBe(2);

    const rows = await db.select().from(schema.connections);
    expect(rows.find((row) => row.id === outlookId)!.cursor).toBe(DELTA_LINK);
    expect(rows.find((row) => row.source === 'gmail')!.cursor).toBe('history-2');
    expect(await db.select().from(schema.messages)).toHaveLength(2);

    const outlookOnly = await executeCommand(
      db, 'connection.lease_mailbox', { owner: 'worker-3', sources: ['outlook'] }, systemContext(),
    ) as { source: string; connection_id: string } | null;
    expect(outlookOnly).toMatchObject({ source: 'outlook', connection_id: outlookId });
  });
});
