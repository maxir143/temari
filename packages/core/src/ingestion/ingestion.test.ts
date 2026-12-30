import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { authorize } from '../identity.ts';
import { newId } from '../ids.ts';
import { executeCommand, type CommandContext } from '../pipeline.ts';
import { accounts, connections, inboundRecords, leadInquiries, leads, outbox } from '../db/schema.ts';
import { withAccount, withSystem } from '../db/scope.ts';
import { createTestDb } from '../testing.ts';
import type { Db } from '../db/client.ts';

const accountA = '018f0000-0000-7000-8000-00000000000a';
const accountB = '018f0000-0000-7000-8000-00000000000b';

function apiContext(accountId: string): CommandContext {
  return {
    accountId,
    actor: { type: 'api_key', id: 'test_key' },
    correlationId: 'cmd_test',
    scopes: ['connections:write', 'leads:write'],
  };
}

function systemContext(accountId: string): CommandContext {
  return {
    accountId,
    actor: { type: 'system', id: 'worker' },
    correlationId: 'evt_test',
  };
}

function rows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  return (result as { rows?: T[] }).rows ?? [];
}

type Connection = { connection_id: string };

async function createConnection(db: Db, accountId: string): Promise<Connection> {
  const connectionId = newId();
  await db.insert(connections).values({ id: connectionId, accountId, source: 'csv', name: 'Test CSV' });
  return { connection_id: connectionId };
}

async function seedRecord(
  db: Db,
  accountId: string,
  connectionId: string,
  payload: unknown = {},
  status: 'received' | 'blocked' | 'transformed' | 'loaded' = 'received',
): Promise<{ inbound_record_id: string }> {
  const id = newId();
  await db.insert(inboundRecords).values({
    id,
    accountId,
    connectionId,
    source: 'csv',
    dedupKey: id,
    payload,
    status,
    ...(status === 'blocked' ? { reason: 'blocked', blockedPhase: 'transform' as const } : {}),
  });
  return { inbound_record_id: id };
}

describe('ingestion', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
    await db.insert(accounts).values([accountA, accountB].map((id) => ({
      id,
      email: `${id}@example.test`,
      name: 'Test broker',
      country: 'MX',
      timezone: 'America/Mexico_City',
    })));
  });

  it('stores the transformed lead, then loads it into one lead and inquiry', async () => {
    const { connection_id: connectionId } = await createConnection(db, accountA);
    const { inbound_record_id: inboundRecordId } = await seedRecord(db, accountA, connectionId, {
      phone: '55 1234 5678',
    });
    const lead = {
      name: 'Ana',
      contacts: [{ kind: 'phone' as const, value: '55 1234 5678' }],
      source: 'api' as const,
    };

    const transformed = await executeCommand(db, 'inbound.transform', {
      inbound_record_id: inboundRecordId, lead,
    }, systemContext(accountA));
    expect(transformed).toEqual({ status: 'transformed' });
    let [record] = await db.select().from(inboundRecords);
    expect(record).toMatchObject({ status: 'transformed', reason: null, blockedPhase: null });
    expect(record?.transformed).toMatchObject(lead);
    expect(await db.select().from(leads)).toEqual([]);
    const transformedEvents = (await db.select().from(outbox))
      .filter((row) => row.type === 'temari.inbound.transformed.v1');
    expect(transformedEvents).toHaveLength(1);
    expect(transformedEvents[0]?.lane).toBe(`ingest:${connectionId}`);

    const result = await executeCommand(db, 'inbound.load', {
      inbound_record_id: inboundRecordId,
    }, systemContext(accountA));

    expect(result).toEqual({ status: 'loaded', lead_id: expect.any(String) });
    [record] = await db.select().from(inboundRecords);
    expect(record).toMatchObject({
      status: 'loaded', leadId: (result as { lead_id: string }).lead_id, reason: null,
    });
    expect(await db.select().from(leads)).toHaveLength(1);
    const inquiries = await db.select().from(leadInquiries);
    expect(inquiries).toHaveLength(1);
    expect(inquiries[0]?.inboundRecordId).toBe(inboundRecordId);
    const events = await db.select().from(outbox);
    expect(events.map((row) => row.type)).toContain('temari.lead.ingested.v1');
  });

  it('blocks a record with a reason and emits a public blocked event', async () => {
    const { connection_id: connectionId } = await createConnection(db, accountA);
    const { inbound_record_id: inboundRecordId } = await seedRecord(db, accountA, connectionId);

    const result = await executeCommand(db, 'inbound.transform', {
      inbound_record_id: inboundRecordId,
      error: 'unsupported payload',
    }, systemContext(accountA));

    expect(result).toEqual({ status: 'blocked' });
    const [record] = await db.select().from(inboundRecords);
    expect(record).toMatchObject({
      status: 'blocked', reason: 'unsupported payload', blockedPhase: 'transform',
    });
    const events = await db.select().from(outbox);
    const blocked = events.filter((row) => row.type === 'temari.inbound.blocked.v1');
    expect(blocked).toHaveLength(1);
    expect(blocked[0]?.envelope.data).toMatchObject({
      inbound_record_id: inboundRecordId,
      connection_id: connectionId,
      source: 'csv',
      reason: 'unsupported payload',
      phase: 'transform',
    });
  });

  it('replays a blocked record with a fresh received event', async () => {
    const { connection_id: connectionId } = await createConnection(db, accountA);
    const { inbound_record_id: inboundRecordId } =
      await seedRecord(db, accountA, connectionId);
    await executeCommand(db, 'inbound.transform', {
      inbound_record_id: inboundRecordId,
      error: 'no mapper',
    }, systemContext(accountA));

    const result = await executeCommand(
      db,
      'inbound.replay',
      { inbound_record_id: inboundRecordId },
      apiContext(accountA),
    );

    expect(result).toEqual({ status: 'received' });
    const [record] = await db.select().from(inboundRecords);
    expect(record).toMatchObject({
      status: 'received', reason: null, blockedPhase: null, transformed: null,
    });
    const events = await db.select().from(outbox);
    expect(events.filter((row) => row.type === 'temari.inbound.received.v1')).toHaveLength(1);
  });

  it('does not duplicate a received event while one is still live', async () => {
    const { connection_id: connectionId } = await createConnection(db, accountA);
    const { inbound_record_id: inboundRecordId } =
      await seedRecord(db, accountA, connectionId);
    await executeCommand(
      db,
      'inbound.replay',
      { inbound_record_id: inboundRecordId },
      apiContext(accountA),
    );
    const before = new Date('2026-01-01T00:00:00Z');
    await db.update(inboundRecords).set({ updatedAt: before });

    const result = await executeCommand(
      db,
      'inbound.replay',
      { inbound_record_id: inboundRecordId },
      apiContext(accountA),
    );

    expect(result).toEqual({ status: 'received' });
    const [record] = await db.select().from(inboundRecords);
    expect(record?.updatedAt.getTime()).toBe(before.getTime());
    const events = await db.select().from(outbox);
    expect(events.filter((row) => row.type === 'temari.inbound.received.v1')).toHaveLength(1);
  });

  it('re-emits a received event after the original one failed terminally', async () => {
    const { connection_id: connectionId } = await createConnection(db, accountA);
    const { inbound_record_id: inboundRecordId } =
      await seedRecord(db, accountA, connectionId);
    await executeCommand(
      db,
      'inbound.replay',
      { inbound_record_id: inboundRecordId },
      apiContext(accountA),
    );
    await db.update(outbox).set({
      status: 'failed',
      attempts: 20,
      lastError: 'mapper unavailable',
    }).where(eq(outbox.type, 'temari.inbound.received.v1'));
    const before = new Date('2026-01-01T00:00:00Z');
    await db.update(inboundRecords).set({ updatedAt: before });

    const result = await executeCommand(
      db,
      'inbound.replay',
      { inbound_record_id: inboundRecordId },
      apiContext(accountA),
    );

    expect(result).toEqual({ status: 'received' });
    const [record] = await db.select().from(inboundRecords);
    expect(record?.updatedAt.getTime()).toBeGreaterThan(before.getTime());
    const events = (await db.select().from(outbox))
      .filter((row) => row.type === 'temari.inbound.received.v1');
    expect(events).toHaveLength(2);
    expect(events.filter((row) => row.status === 'failed')).toHaveLength(1);
    expect(events.filter((row) => row.status === 'queued')).toHaveLength(1);
  });

  it('blocks at load and replays from transformed without re-emitting received', async () => {
    const { connection_id: connectionId } = await createConnection(db, accountA);
    const { inbound_record_id: inboundRecordId } = await seedRecord(db, accountA, connectionId);
    const lead = {
      contacts: [{ kind: 'phone' as const, value: 'not-a-phone' }],
      source: 'api' as const,
    };
    await executeCommand(db, 'inbound.transform', {
      inbound_record_id: inboundRecordId, lead,
    }, systemContext(accountA));

    expect(await executeCommand(db, 'inbound.load', {
      inbound_record_id: inboundRecordId,
    }, systemContext(accountA))).toEqual({ status: 'blocked' });

    let [record] = await db.select().from(inboundRecords);
    expect(record).toMatchObject({
      status: 'blocked', reason: 'no valid contact', blockedPhase: 'load',
    });
    expect(record?.transformed).toMatchObject(lead);
    const blocked = (await db.select().from(outbox))
      .filter((row) => row.type === 'temari.inbound.blocked.v1');
    expect(blocked[0]?.envelope.data).toMatchObject({ phase: 'load' });

    await db.update(outbox).set({ status: 'done', processedAt: new Date() })
      .where(eq(outbox.type, 'temari.inbound.transformed.v1'));

    expect(await executeCommand(
      db,
      'inbound.replay',
      { inbound_record_id: inboundRecordId },
      apiContext(accountA),
    )).toEqual({ status: 'transformed' });
    [record] = await db.select().from(inboundRecords);
    expect(record).toMatchObject({ status: 'transformed', reason: null, blockedPhase: null });
    const events = await db.select().from(outbox);
    expect(events.filter((row) => row.type === 'temari.inbound.transformed.v1')).toHaveLength(2);
  });

  it('replays a transformed record at load without re-emitting the transform trigger', async () => {
    const { connection_id: connectionId } = await createConnection(db, accountA);
    const { inbound_record_id: inboundRecordId } = await seedRecord(db, accountA, connectionId);
    const lead = {
      name: 'Ana',
      contacts: [{ kind: 'phone' as const, value: '55 1234 5678' }],
      source: 'api' as const,
    };
    await executeCommand(db, 'inbound.transform', {
      inbound_record_id: inboundRecordId, lead,
    }, systemContext(accountA));
    // A terminally failed load event leaves the transformed record unloaded.
    await db.update(outbox).set({
      status: 'failed',
      attempts: 20,
      lastError: 'load event lost',
    }).where(eq(outbox.type, 'temari.inbound.transformed.v1'));

    expect(await executeCommand(
      db,
      'inbound.replay',
      { inbound_record_id: inboundRecordId },
      apiContext(accountA),
    )).toEqual({ status: 'transformed' });

    const [record] = await db.select().from(inboundRecords);
    expect(record).toMatchObject({ status: 'transformed', reason: null, blockedPhase: null });
    expect(record?.transformed).toMatchObject(lead);
    const events = await db.select().from(outbox);
    const transformed = events.filter((row) => row.type === 'temari.inbound.transformed.v1');
    expect(transformed).toHaveLength(2);
    expect(transformed.filter((row) => row.status === 'queued')).toHaveLength(1);
  });

  it('refuses to replay a loaded record', async () => {
    const { connection_id: connectionId } = await createConnection(db, accountA);
    const { inbound_record_id: inboundRecordId } = await seedRecord(db, accountA, connectionId);
    await executeCommand(db, 'inbound.transform', {
      inbound_record_id: inboundRecordId,
      lead: {
        name: 'Ana',
        contacts: [{ kind: 'phone', value: '55 1234 5678' }],
        source: 'api',
      },
    }, systemContext(accountA));
    await executeCommand(db, 'inbound.load', {
      inbound_record_id: inboundRecordId,
    }, systemContext(accountA));

    await expect(executeCommand(
      db,
      'inbound.replay',
      { inbound_record_id: inboundRecordId },
      apiContext(accountA),
    )).rejects.toMatchObject({ code: 'invalid_input' });

    const [record] = await db.select().from(inboundRecords);
    expect(record?.status).toBe('loaded');
    const events = await db.select().from(outbox);
    expect(events.filter((row) => row.type === 'temari.inbound.transformed.v1')).toHaveLength(1);
  });

  it('enables forced RLS with a tenant policy on inbound_records', async () => {
    const [flag] = rows<{ rowSecurity: boolean; forceRowSecurity: boolean }>(await db.execute(sql`
      select relrowsecurity as "rowSecurity", relforcerowsecurity as "forceRowSecurity"
      from pg_class where oid = 'inbound_records'::regclass
    `));
    expect(flag).toMatchObject({ rowSecurity: true, forceRowSecurity: true });

    const policies = rows<{ policyName: string }>(await db.execute(sql`
      select policyname as "policyName" from pg_policies
      where schemaname = 'public' and tablename = 'inbound_records'
    `));
    expect(policies.map((policy) => policy.policyName)).toContain('tenant_isolation');
  });

  it('fails closed across accounts and without a scope on inbound_records', async () => {
    const { connection_id: connectionId } = await createConnection(db, accountA);
    const { inbound_record_id: inboundRecordId } = await seedRecord(db, accountA, connectionId, {
      secret: 'tenant A',
    });

    let visible: unknown[] = [];
    await expect(withAccount(db, accountB, async (tx) => {
      visible = await tx.select().from(inboundRecords)
        .where(eq(inboundRecords.id, inboundRecordId));
      await tx.insert(inboundRecords).values({
        id: newId(),
        accountId: accountA,
        connectionId,
        source: 'csv',
        dedupKey: 'b-write',
        payload: { secret: 'tenant B' },
        status: 'received',
      });
    })).rejects.toThrow();
    expect(visible).toEqual([]);
    await withSystem(db, async (tx) => {
      expect(await tx.select().from(inboundRecords)).toEqual([]);
    });
  });

  it('rejects api_key, operator and unscoped actors on internal commands', async () => {
    const { connection_id: connectionId } = await createConnection(db, accountA);
    const { inbound_record_id } = await seedRecord(db, accountA, connectionId);
    for (const actor of [
      { type: 'api_key' as const, id: 'test_key' },
      { type: 'operator' as const, id: 'test_operator' },
      { type: 'assistant' as const, id: 'test_assistant' },
    ]) {
      await expect(executeCommand(
        db,
        'inbound.transform',
        { inbound_record_id, error: `denied-${actor.type}` },
        { ...apiContext(accountA), actor },
      )).rejects.toMatchObject({ code: 'forbidden' });
    }
    await expect(executeCommand(
      db,
      'inbound.transform',
      { inbound_record_id, error: 'unscoped' },
      { ...systemContext(accountA), accountId: null },
    )).rejects.toMatchObject({ code: 'forbidden' });
    for (const name of ['inbound.transform', 'inbound.load'] as const) {
      expect(() => authorize(
        { ...apiContext(accountA), actor: { type: 'api_key', id: 'test_key' } },
        name,
      )).toThrow();
    }

    const allowed = await executeCommand(
      db,
      'inbound.transform',
      { inbound_record_id, error: 'integration' },
      { ...systemContext(accountA), actor: { type: 'integration', id: 'adapter' } },
    );
    expect(allowed).toEqual({ status: 'blocked' });
  });

  it('refuses to transform or load a record past its phase', async () => {
    const { connection_id: connectionId } = await createConnection(db, accountA);
    const blocked = await seedRecord(db, accountA, connectionId, {}, 'blocked');
    const loaded = await seedRecord(db, accountA, connectionId);
    const lead = {
      name: 'Ana',
      contacts: [{ kind: 'phone' as const, value: '55 1234 5678' }],
      source: 'api' as const,
    };

    await executeCommand(db, 'inbound.transform', {
      inbound_record_id: loaded.inbound_record_id, lead,
    }, systemContext(accountA));
    await executeCommand(db, 'inbound.load', {
      inbound_record_id: loaded.inbound_record_id,
    }, systemContext(accountA));

    for (const id of [blocked.inbound_record_id, loaded.inbound_record_id]) {
      await expect(executeCommand(db, 'inbound.transform', {
        inbound_record_id: id, error: 'again',
      }, systemContext(accountA))).rejects.toMatchObject({ code: 'invalid_input' });
      await expect(executeCommand(db, 'inbound.transform', {
        inbound_record_id: id, lead,
      }, systemContext(accountA))).rejects.toMatchObject({ code: 'invalid_input' });
      await expect(executeCommand(db, 'inbound.load', {
        inbound_record_id: id,
      }, systemContext(accountA))).rejects.toMatchObject({ code: 'invalid_input' });
    }
    expect(await db.select().from(leads)).toHaveLength(1);
  });
});
