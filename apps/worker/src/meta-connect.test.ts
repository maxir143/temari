import { RetryableError } from '@temari/adapters';
import { EventEnvelope, connectionMetaPageLinkedV1 } from '@temari/contracts';
import { executeCommand, newId, type Db } from '@temari/core';
import { decryptSecret, encryptSecret, schema } from '@temari/core/testing';;
import { createTestDb } from '@temari/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMappers } from './mappers.ts';
import { createSubscribers } from './subscribers.ts';

const ACCOUNT_ID = '018f0000-0000-7000-8000-00000000000a';
const SECRETS_KEY = Buffer.from(`${'a'.repeat(43)}=`, 'base64');
const PAGE_TOKEN = 'page-token-secret';
const PAGE_ID = 'page-123';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('Meta page subscription worker', () => {
  let db: Db;
  let connectionId: string;

  beforeEach(async () => {
    db = await createTestDb();
    await db.insert(schema.accounts).values({
      id: ACCOUNT_ID,
      name: 'Test broker',
      country: 'MX',
      timezone: 'America/Mexico_City',
    });
    const linked = await executeCommand(db, 'connection.link_meta_page', {
      page_id: PAGE_ID,
      page_name: 'Test page',
      credentials: encryptSecret(PAGE_TOKEN, SECRETS_KEY),
    }, {
      accountId: ACCOUNT_ID,
      actor: { type: 'integration', id: 'meta_oauth' },
      correlationId: 'setup',
    }) as { connection_id: string };
    connectionId = linked.connection_id;
  });

  function envelope(accountId: string = ACCOUNT_ID, connection = connectionId) {
    return EventEnvelope.parse({
      specversion: '1.0',
      id: newId(),
      type: 'temari.connection.meta_page_linked.v1',
      source: `temari/accounts/${accountId}`,
      subject: `connection/${connection}`,
      time: '2026-12-03T00:00:00.000Z',
      data: { connection_id: connection, page_id: PAGE_ID },
      temariactor: { type: 'integration', id: 'meta_oauth' },
      temaricorrelation: 'cmd_test',
    });
  }

  function subscriber(fetchImpl: typeof fetch) {
    const subs = createSubscribers({
      db,
      mailer: { send: vi.fn() },
      mappers: createMappers(),
      secretsKey: SECRETS_KEY,
      fetchImpl,
    });
    const handler = subs[connectionMetaPageLinkedV1.type]?.[0];
    expect(handler).toBeDefined();
    return handler!;
  }

  it('subscribes the page with the decrypted page token', async () => {
    const mock = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) =>
      jsonResponse({ success: true }));

    await subscriber(mock as unknown as typeof fetch)(envelope());

    const [url, init] = mock.mock.calls[0]!;
    expect(String(url)).toContain(`/${PAGE_ID}/subscribed_apps`);
    expect(String(url)).toContain('subscribed_fields=leadgen');
    expect(String(url)).toContain(`access_token=${encodeURIComponent(PAGE_TOKEN)}`);
    expect(init).toMatchObject({ method: 'POST' });
    const [connection] = await db.select().from(schema.connections);
    expect(decryptSecret(connection!.credentials!, SECRETS_KEY)).toBe(PAGE_TOKEN);
  });

  it('throws RetryableError on a 500 so the outbox retries', async () => {
    const fetchImpl = (async () => jsonResponse({}, 500)) as unknown as typeof fetch;

    await expect(subscriber(fetchImpl)(envelope())).rejects.toBeInstanceOf(RetryableError);
  });

  it('throws RetryableError on 429 and network failures', async () => {
    for (const fetchImpl of [
      async () => jsonResponse({}, 429),
      async () => { throw new Error(`socket broke for ${PAGE_TOKEN}`); },
    ] as unknown as typeof fetch[]) {
      await expect(subscriber(fetchImpl)(envelope())).rejects.toBeInstanceOf(RetryableError);
    }
  });

  it('does not retry a Graph 4xx and never echoes the token', async () => {
    const fetchImpl = (async () => jsonResponse({
      error: { message: `bad token ${PAGE_TOKEN}`, code: 190, type: 'OAuthException' },
    }, 400)) as unknown as typeof fetch;

    const error = await subscriber(fetchImpl)(envelope()).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(RetryableError);
    expect(error instanceof Error ? error.message : String(error)).toBe(
      'graph error 400 190/OAuthException',
    );
  });

  it('rejects a page linked to another account', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ success: true })) as unknown as typeof fetch;

    await expect(subscriber(fetchImpl)(envelope('018f0000-0000-7000-8000-00000000000b')))
      .rejects.toThrow('meta page connection mismatch');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
