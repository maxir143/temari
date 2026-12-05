import type { EventEnvelope } from '@temari/contracts';
import { executeCommand, newId, type CommandContext, type Db } from '@temari/core';
import { outbox, schema, type Tx } from '@temari/core/testing';;
import { createTestDb } from '@temari/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { drainOnce } from './drain.ts';
import type { Subscriber } from './subscribers.ts';

const ctx: CommandContext = {
  accountId: null,
  actor: { type: 'system', id: 'test_runner' },
  correlationId: 'cmd_test_correlation',
};

async function seedEvent(db: Db, name: string): Promise<string> {
  const accountId = newId();
  await executeCommand(
    db,
    'auth.otp_request',
    { email: `${name.toLowerCase().replace(/\s+/g, '-')}@temari.local` },
    ctx,
    {
      'auth.otp_request': async (tx: Tx) => {
        await tx.insert(schema.accounts).values({
          id: accountId,
          name,
          country: 'MX',
          timezone: 'America/Mexico_City',
        });
        return {
          output: { ok: true },
          events: [
            {
              type: 'temari.account.created.v1',
              accountId,
              subject: `account/${accountId}`,
              data: { account_id: accountId, name, country: 'MX' },
            },
          ],
        };
      },
    },
  );
  return accountId;
}

async function statusesByAccount(db: Db): Promise<Map<string | null, string>> {
  const rows = await db.select().from(outbox);
  return new Map(rows.map((row) => [row.accountId, row.status]));
}

describe('drainOnce', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
  });

  it('marks a processed row done', async () => {
    const accountId = await seedEvent(db, 'Done broker');

    expect(await drainOnce(db, {})).toBe(1);
    expect((await statusesByAccount(db)).get(accountId)).toBe('done');
  });

  it('requeues a throwing subscriber row while other rows in the batch are done', async () => {
    const failingId = await seedEvent(db, 'Failing broker');
    const healthyId = await seedEvent(db, 'Healthy broker');
    const failingSubscriber: Subscriber = async (envelope: EventEnvelope) => {
      if (envelope.subject === `account/${failingId}`) throw new Error('sender exploded');
    };

    expect(await drainOnce(db, { 'temari.account.created.v1': [failingSubscriber] })).toBe(2);

    const statuses = await statusesByAccount(db);
    expect(statuses.get(failingId)).toBe('queued');
    expect(statuses.get(healthyId)).toBe('done');

    const rows = await db.select().from(outbox);
    expect(rows.find((row) => row.accountId === failingId)?.lastError).toBe('sender exploded');
  });

  it('scrubs internal event data after draining and keeps public event data', async () => {
    await executeCommand(db, 'auth.otp_request', { email: 'drain-otp@temari.local' }, ctx);
    const accountId = await seedEvent(db, 'Kept broker');

    expect(await drainOnce(db, {})).toBe(2);

    const rows = await db.select().from(outbox);
    const otp = rows.find((row) => row.type === 'temari.auth.otp_requested.v1');
    expect(otp?.status).toBe('done');
    expect(otp?.envelope.data).toBeNull();
    const created = rows.find((row) => row.accountId === accountId);
    expect(created?.status).toBe('done');
    expect(created?.envelope.data).toMatchObject({ account_id: accountId, name: 'Kept broker' });
  });

  it('processes claimed rows without re-querying the outbox', async () => {
    await seedEvent(db, 'Claimed broker');
    const findFirst = vi.spyOn(db.query.outbox, 'findFirst');

    expect(await drainOnce(db, {})).toBe(1);
    expect(findFirst).not.toHaveBeenCalled();
  });

  it('returns 0 for an empty outbox', async () => {
    expect(await drainOnce(db)).toBe(0);
  });
});
