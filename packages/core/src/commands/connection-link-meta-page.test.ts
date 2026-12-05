import { executeCommand, type CommandContext } from '../index.ts';
import { schema, withAccount } from '../testing.ts';;
import { createTestDb } from '../testing.ts';
import { describe, expect, it } from 'vitest';
import {
  connectionLinkMetaPageHandler,
  loadConnectionCredentials,
} from './connection-link-meta-page.ts';

const accountA = '018f0000-0000-7000-8000-00000000000a';
const accountB = '018f0000-0000-7000-8000-00000000000b';

function context(accountId: string): CommandContext {
  return {
    accountId,
    actor: { type: 'integration', id: 'meta-oauth' },
    correlationId: 'cmd_test',
  };
}

async function setup() {
  const db = await createTestDb();
  await db.insert(schema.accounts).values([
    { id: accountA, name: 'A', country: 'MX', timezone: 'America/Mexico_City' },
    { id: accountB, name: 'B', country: 'MX', timezone: 'America/Mexico_City' },
  ]);
  return db;
}

function link(db: Awaited<ReturnType<typeof setup>>, accountId: string, credentials: string) {
  return executeCommand(db, 'connection.link_meta_page', {
    page_id: 'page-123',
    page_name: 'Temari page',
    credentials,
  }, context(accountId)) as Promise<{ connection_id: string }>;
}

describe('connection.link_meta_page', () => {
  it('upserts a page in the same account and keeps one connection id', async () => {
    const db = await setup();
    const first = await link(db, accountA, 'cipher-1');
    const second = await link(db, accountA, 'cipher-2');

    expect(second.connection_id).toBe(first.connection_id);
    const connections = await db.select().from(schema.connections);
    expect(connections).toHaveLength(1);
    expect(connections[0]).toMatchObject({
      id: first.connection_id,
      source: 'meta_lead_ads',
      externalRef: 'page-123',
      name: 'Temari page',
      credentials: 'cipher-2',
      status: 'active',
    });
    expect(await loadConnectionCredentials(db, accountA, first.connection_id)).toBe('cipher-2');
    expect(await loadConnectionCredentials(db, accountB, first.connection_id)).toBeNull();
  });

  it('refuses a page already linked to another account', async () => {
    const db = await setup();
    await link(db, accountA, 'cipher-1');

    await expect(link(db, accountB, 'cipher-2')).rejects.toMatchObject({ code: 'forbidden' });
    expect(await db.select().from(schema.connections)).toHaveLength(1);
    expect(await loadConnectionCredentials(db, accountA, '018f0000-0000-7000-8000-000000000099'))
      .toBeNull();
  });

  it('cannot overwrite another account\'s page when the pre-check misses (race)', async () => {
    const db = await setup();
    const linked = await link(db, accountA, 'cipher-1');

    // The conflict clause, not a read-then-write check, decides ownership.
    await expect(withAccount(db, accountB, (tx) =>
      connectionLinkMetaPageHandler(tx, {
        page_id: 'page-123',
        page_name: 'Other page',
        credentials: 'cipher-race',
      }, context(accountB)))).rejects.toMatchObject({ code: 'forbidden' });

    const rows = await db.select().from(schema.connections);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: linked.connection_id, accountId: accountA });
    expect(rows[0]?.credentials).toBe('cipher-1');
  });

  it('is not callable without an account', async () => {
    const db = await setup();
    await expect(executeCommand(db, 'connection.link_meta_page', {
      page_id: 'page-123',
      page_name: 'Temari page',
      credentials: 'cipher-1',
    }, {
      accountId: null,
      actor: { type: 'system', id: 'test' },
      correlationId: 'cmd_test',
    })).rejects.toMatchObject({ code: 'forbidden' });
  });
});
