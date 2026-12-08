import { describe, expect, it } from 'vitest';
import {
  accountA, accountB, context, freshDb, integrationActor, userActor,
} from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { connections, inboundRecords, leads, properties, propertyExternalRefs } from '../db/schema.ts';
import { newId } from '../ids.ts';
import { executeCommand, type CommandContext } from '../pipeline.ts';
import { executeQuery } from './pipeline.ts';

function settingsCtx(accountId: string): CommandContext {
  return {
    ...context(accountId, userActor),
    scopes: ['leads:read' as const, 'connections:write' as const],
  };
}

async function seedConnection(
  db: Db, accountId: string, cursor: string | null,
): Promise<string> {
  const id = newId();
  await db.insert(connections).values({
    id, accountId, source: 'easybroker', name: 'EasyBroker', status: 'active', cursor,
  });
  return id;
}

describe('import.skip', () => {
  it('stores a skipped row as blocked and updates it on a repeat', async () => {
    const db = await freshDb();
    const connectionId = await seedConnection(db, accountA, null);
    const ctx = context(accountA, integrationActor);

    const first = await executeCommand(db, 'inbound.skip', {
      connection_id: connectionId,
      dedup_key: 'easybroker:skip:properties:EB-1',
      reason: 'invalid_row',
      payload: { public_id: 'EB-1' },
    }, ctx) as { inbound_record_id: string };

    const [created] = await db.select().from(inboundRecords);
    expect(created).toMatchObject({
      id: first.inbound_record_id,
      accountId: accountA,
      connectionId,
      source: 'easybroker',
      status: 'blocked',
      blockedPhase: 'transform',
      reason: 'invalid_row',
      attempts: 0,
    });

    const second = await executeCommand(db, 'inbound.skip', {
      connection_id: connectionId,
      dedup_key: 'easybroker:skip:properties:EB-1',
      reason: 'property detail unavailable',
      payload: { public_id: 'EB-1' },
    }, ctx) as { inbound_record_id: string };
    expect(second.inbound_record_id).toBe(first.inbound_record_id);

    const rows = await db.select().from(inboundRecords);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: 'blocked',
      reason: 'property detail unavailable',
      attempts: 1,
    });
  });

  it('keeps a null vendor row as a JSON null payload instead of failing the skip', async () => {
    const db = await freshDb();
    const connectionId = await seedConnection(db, accountA, null);

    await executeCommand(db, 'inbound.skip', {
      connection_id: connectionId,
      dedup_key: 'easybroker:skip:properties:null',
      reason: 'invalid_row',
      payload: null,
    }, context(accountA, integrationActor));

    const [row] = await db.select().from(inboundRecords);
    expect(row).toMatchObject({ status: 'blocked', dedupKey: 'easybroker:skip:properties:null' });
    expect(row?.payload).toBeNull();
  });
});

describe('import queries', () => {
  it('summarizes stream watermarks and counts without leaking the cursor or credentials', async () => {
    const db = await freshDb();
    const connectionId = await seedConnection(db, accountA, JSON.stringify({
      properties: { since: '2026-01-02T00:00:00.000Z' },
      statuses: {
        page: 'https://api.easybroker.com/v2/listing_statuses?page=2',
        scanSince: '2026-01-01T00:00:00.000Z',
        completed: '2026-01-02T00:00:00.000Z',
        last_error: 'easybroker page limit exceeded',
        last_error_at: '2026-01-03T00:00:00.000Z',
      },
    }));
    const propertyId = newId();
    await db.insert(properties).values({
      id: propertyId, accountId: accountA, kind: 'house', name: 'Casa Condesa',
    });
    await db.insert(propertyExternalRefs).values({
      id: newId(), accountId: accountA, propertyId, source: 'easybroker', externalId: 'EB-1',
    });
    const leadId = newId();
    await db.insert(leads).values({ id: leadId, accountId: accountA });
    await db.insert(inboundRecords).values([
      {
        id: newId(),
        accountId: accountA,
        connectionId,
        source: 'easybroker',
        dedupKey: 'easybroker:contact_request:1',
        payload: { kind: 'contact_request' },
        status: 'loaded',
        leadId,
      },
      {
        id: newId(),
        accountId: accountA,
        connectionId,
        source: 'easybroker',
        dedupKey: 'easybroker:skip:properties:EB-BAD',
        payload: { public_id: 'EB-BAD' },
        status: 'blocked',
        reason: 'invalid_row',
        blockedPhase: 'transform',
      },
    ]);

    const result = await executeQuery(db, 'import.overview', {}, settingsCtx(accountA)) as {
      items: {
        connection_id: string;
        source: string;
        status: string;
        streams: { stream: string; since: string | null; scanSince: string | null; completed: string | null; last_error: string | null; last_error_at: string | null }[];
        counts: { properties: number | null; leads: number; blocked: number };
      }[];
    };

    expect(result.items).toHaveLength(1);
    const item = result.items[0]!;
    expect(item).toMatchObject({
      connection_id: connectionId,
      source: 'easybroker',
      status: 'active',
      counts: { properties: 1, leads: 1, blocked: 1 },
    });
    expect(item.streams.map((stream) => stream.stream))
      .toEqual(['properties', 'statuses', 'contacts', 'contact_requests']);
    expect(item.streams[0]).toMatchObject({
      since: '2026-01-02T00:00:00.000Z', completed: null, last_error: null,
    });
    expect(item.streams[1]).toMatchObject({
      since: null,
      scanSince: '2026-01-01T00:00:00.000Z',
      completed: '2026-01-02T00:00:00.000Z',
      last_error: 'easybroker page limit exceeded',
      last_error_at: '2026-01-03T00:00:00.000Z',
    });

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('cursor');
    expect(serialized).not.toContain('api.easybroker.com');
  });

  it('lists records per account and filters by status without cross-account leakage', async () => {
    const db = await freshDb();
    const connectionId = await seedConnection(db, accountA, null);
    const otherConnection = await seedConnection(db, accountB, null);
    const loadedId = newId();
    await db.insert(inboundRecords).values([
      {
        id: loadedId,
        accountId: accountA,
        connectionId,
        source: 'easybroker',
        dedupKey: 'easybroker:contact_request:1',
        payload: { kind: 'contact_request' },
        status: 'loaded',
      },
      {
        id: newId(),
        accountId: accountA,
        connectionId,
        source: 'easybroker',
        dedupKey: 'easybroker:skip:properties:EB-BAD',
        payload: { public_id: 'EB-BAD' },
        status: 'blocked',
        reason: 'invalid_row',
        blockedPhase: 'transform',
      },
      {
        id: newId(),
        accountId: accountB,
        connectionId: otherConnection,
        source: 'easybroker',
        dedupKey: 'easybroker:contact_request:9',
        payload: { kind: 'contact_request' },
        status: 'loaded',
      },
    ]);

    const all = await executeQuery(db, 'import.records', {}, settingsCtx(accountA)) as {
      items: { id: string; status: string; reason: string | null }[];
    };
    expect(all.items).toHaveLength(2);
    expect(all.items.map((row) => row.id)).toContain(loadedId);
    expect(JSON.stringify(all)).not.toContain('contact_request:9');

    const blocked = await executeQuery(db, 'import.records', { status: 'blocked' }, settingsCtx(accountA)) as {
      items: { status: string; reason: string | null; dedup_key: string }[];
    };
    expect(blocked.items).toHaveLength(1);
    expect(blocked.items[0]).toMatchObject({ status: 'blocked', reason: 'invalid_row' });
    expect(blocked.items[0]).not.toHaveProperty('payload');
  });

  it('counts merged properties once and reports the source total on one connection', async () => {
    const db = await freshDb();
    const first = await seedConnection(db, accountA, null);
    const second = await seedConnection(db, accountA, null);
    const propertyId = newId();
    // A merge leaves two external ids pointing at the same property.
    await db.insert(properties).values({
      id: propertyId, accountId: accountA, kind: 'house', name: 'Casa Condesa',
    });
    await db.insert(propertyExternalRefs).values([
      { id: newId(), accountId: accountA, propertyId, source: 'easybroker', externalId: 'EB-1' },
      { id: newId(), accountId: accountA, propertyId, source: 'easybroker', externalId: 'EB-2' },
    ]);

    const result = await executeQuery(db, 'import.overview', {}, settingsCtx(accountA)) as {
      items: { connection_id: string; counts: { properties: number | null } }[];
    };

    const byId = new Map(result.items.map((item) => [item.connection_id, item.counts.properties]));
    // Exactly one row reports the source total; the other one carries null, never a stale copy.
    expect([...byId.values()].filter((count) => count !== null)).toEqual([1]);
    expect(byId.size).toBe(2);
    expect([...byId.keys()].sort()).toEqual([first, second].sort());
  });
});
