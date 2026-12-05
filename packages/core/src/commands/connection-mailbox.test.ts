import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { newId, type CommandContext, type Db } from '../index.ts';
import { decryptSecret, encryptSecret, schema } from '../testing.ts';;
import { createTestDb } from '../testing.ts';
import { executeCommand } from '../pipeline.ts';

const ACCOUNT = '018f0000-0000-7000-8000-00000000000a';
const KEY = `${'a'.repeat(43)}=`;
const MAILBOX = 'broker@example.com';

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

async function seed(db: Db) {
  await db.insert(schema.accounts).values({
    id: ACCOUNT, name: 'Broker', country: 'MX', timezone: 'America/Mexico_City',
  });
  for (const source of ['gmail', 'outlook'] as const) {
    await executeCommand(db, 'connection.link_email', {
      source,
      email: MAILBOX,
      credentials: encryptSecret(`${source}-credentials`, KEY),
      cursor: source === 'gmail' ? 'history-1' : '2026-12-01T00:00:00.000Z',
    }, accountContext());
  }
}

describe('mailbox connections', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
    await seed(db);
  });

  it('links the same address separately for Gmail and Outlook', async () => {
    const rows = await db.select().from(schema.connections);
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.source).sort()).toEqual(['gmail', 'outlook']);
    expect(rows.every((row) => row.externalRef === MAILBOX)).toBe(true);
  });

  it('leases both sources in turn with one shared lease', async () => {
    const first = await executeCommand(
      db, 'connection.lease_mailbox', { owner: 'worker-1' }, systemContext(),
    ) as { connection_id: string; source: string } | null;
    expect(['gmail', 'outlook']).toContain(first!.source);

    await executeCommand(db, 'connection.release_lease', {
      connection_id: first!.connection_id, owner: 'worker-1',
    }, accountContext());
    await db.update(schema.connections)
      .set({ leasedUntil: new Date(Date.now() - 1000) })
      .where(eq(schema.connections.id, first!.connection_id));

    const second = await executeCommand(
      db, 'connection.lease_mailbox', { owner: 'worker-2' }, systemContext(),
    ) as { connection_id: string; source: string } | null;
    expect(second!.source).not.toBe(first!.source);

    await executeCommand(db, 'connection.release_lease', {
      connection_id: second!.connection_id, owner: 'worker-2',
    }, accountContext());
    const outlookOnly = await executeCommand(
      db, 'connection.lease_mailbox', { owner: 'worker-3', sources: ['outlook'] }, systemContext(),
    ) as { source: string } | null;
    expect(outlookOnly!.source).toBe('outlook');
  });

  it('keeps a disabled mailbox disabled when refreshing its Outlook credentials', async () => {
    const [outlook] = (await db.select().from(schema.connections))
      .filter((row) => row.source === 'outlook');
    await db.update(schema.connections)
      .set({ status: 'disabled' })
      .where(eq(schema.connections.id, outlook!.id));

    await executeCommand(db, 'connection.link_email', {
      source: 'outlook', email: MAILBOX, credentials: encryptSecret('rotated', KEY),
    }, accountContext());

    const rows = await db.select().from(schema.connections);
    expect(rows.find((row) => row.source === 'outlook')).toMatchObject({ status: 'disabled' });
    expect(decryptSecret(rows.find((row) => row.source === 'gmail')!.credentials!, KEY))
      .toBe('gmail-credentials');
  });
});
