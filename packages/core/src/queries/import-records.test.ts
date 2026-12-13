import { describe, expect, it } from 'vitest';
import { inboundRecords } from '../db/schema.ts';
import { newId } from '../ids.ts';
import { connections } from '../db/schema.ts';
import { accountA, accountB, freshDb } from '../conversations/test-support.ts';
import { executeQuery } from './pipeline.ts';

type ImportRecords = {
  items: {
    id: string;
    connection_id: string;
    source: string;
    dedup_key: string;
    status: string;
    reason: string | null;
    blocked_phase: string | null;
    lead_id: string | null;
    attempts: number;
    created_at: string;
    updated_at: string;
  }[];
};

async function seedConnection(db: Awaited<ReturnType<typeof freshDb>>) {
  const connectionId = newId();
  await db.insert(connections).values({
    id: connectionId,
    accountId: accountA,
    source: 'api',
    status: 'active',
    name: 'Test channel',
  });
  return { connectionId };
}

async function seedRecord(
  db: Awaited<ReturnType<typeof freshDb>>,
  input: {
    accountId?: string;
    connectionId?: string;
    source?: string;
    dedupKey?: string;
    status?: string;
    reason?: string | null;
    blockedPhase?: string | null;
    updatedAt?: Date;
  } = {},
): Promise<string> {
  const id = newId();
  await db.insert(inboundRecords).values({
    id,
    accountId: input.accountId ?? accountA,
    connectionId: input.connectionId ?? (await seedConnection(db)).connectionId,
    source: input.source ?? 'api',
    dedupKey: input.dedupKey ?? `dedup-${id}`,
    payload: { secret: 'raw-vendor-row' },
    status: input.status ?? 'received',
    reason: input.reason ?? null,
    blockedPhase: input.blockedPhase ?? null,
    ...(input.updatedAt ? { updatedAt: input.updatedAt } : {}),
  });
  return id;
}

describe('import.records', () => {
  it('returns only the caller account rows and never the payload', async () => {
    const db = await freshDb();
    const mine = await seedRecord(db);
    await seedRecord(db, { accountId: accountB });

    const result = await executeQuery(
      db, 'import.records', {}, {
        accountId: accountA,
        actor: { type: 'api_key', id: 'test_key' },
        correlationId: 'test_import_records',
        scopes: ['leads:read'],
      },
    ) as ImportRecords;

    expect(result.items.map((item) => item.id)).toEqual([mine]);
    expect(result.items[0]).toMatchObject({
      connection_id: expect.any(String),
      source: 'api',
      status: 'received',
      reason: null,
      blocked_phase: null,
      lead_id: null,
      attempts: 0,
    });
    expect(JSON.stringify(result)).not.toContain('payload');
    expect(JSON.stringify(result)).not.toContain('raw-vendor-row');
  });

  it('filters by status and connection_id', async () => {
    const db = await freshDb();
    const { connectionId } = await seedConnection(db);
    const blocked = await seedRecord(db, {
      connectionId, status: 'blocked', reason: 'Mapeo incompleto', blockedPhase: 'transform',
    });
    await seedRecord(db, { connectionId, status: 'loaded' });
    await seedRecord(db, { status: 'blocked' });

    const result = await executeQuery(
      db, 'import.records', { status: 'blocked', connection_id: connectionId }, {
        accountId: accountA,
        actor: { type: 'api_key', id: 'test_key' },
        correlationId: 'test_import_records',
        scopes: ['leads:read'],
      },
    ) as ImportRecords;

    expect(result.items.map((item) => item.id)).toEqual([blocked]);
    expect(result.items[0]).toMatchObject({
      status: 'blocked', reason: 'Mapeo incompleto', blocked_phase: 'transform',
    });
  });

  it('orders newest-updated first and honours limit', async () => {
    const db = await freshDb();
    const old = await seedRecord(db, { updatedAt: new Date('2026-01-01T00:00:00Z') });
    const newest = await seedRecord(db, { updatedAt: new Date('2026-01-03T00:00:00Z') });
    const middle = await seedRecord(db, { updatedAt: new Date('2026-01-02T00:00:00Z') });

    const result = await executeQuery(
      db, 'import.records', { limit: 2 }, {
        accountId: accountA,
        actor: { type: 'api_key', id: 'test_key' },
        correlationId: 'test_import_records',
        scopes: ['leads:read'],
      },
    ) as ImportRecords;

    expect(result.items.map((item) => item.id)).toEqual([newest, middle]);
  });

  it('continues past the cursor to reach older rows', async () => {
    const db = await freshDb();
    const old = await seedRecord(db, { updatedAt: new Date('2026-01-01T00:00:00Z') });
    const newest = await seedRecord(db, { updatedAt: new Date('2026-01-03T00:00:00Z') });
    const middle = await seedRecord(db, { updatedAt: new Date('2026-01-02T00:00:00Z') });

    const first = await executeQuery(
      db, 'import.records', { limit: 2 }, {
        accountId: accountA,
        actor: { type: 'api_key', id: 'test_key' },
        correlationId: 'test_import_records',
        scopes: ['leads:read'],
      },
    ) as ImportRecords;
    const last = first.items.at(-1);
    if (!last) throw new Error('first page empty');

    const second = await executeQuery(
      db, 'import.records',
      { limit: 2, before_updated_at: last.updated_at, before_id: last.id },
      {
        accountId: accountA,
        actor: { type: 'api_key', id: 'test_key' },
        correlationId: 'test_import_records',
        scopes: ['leads:read'],
      },
    ) as ImportRecords;

    expect(second.items.map((item) => item.id)).toEqual([old]);
  });
});
