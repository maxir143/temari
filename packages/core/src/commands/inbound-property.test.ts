import { describe, expect, it } from 'vitest';
import { accountA, freshDb } from '../conversations/test-support.ts';
import { inboundRecords, properties } from '../db/schema.ts';
import { newId } from '../ids.ts';
import { createDefaultHandlers, executeCommand } from '../index.ts';
import { decodeSecretsKey } from '../testing.ts';

const secretsKey = decodeSecretsKey(`${'a'.repeat(43)}=`);
const ctx = {
  accountId: accountA,
  actor: { type: 'system' as const, id: 'test_worker' },
  correlationId: 'inbound_property_test',
  scopes: ['connections:write' as const],
};

describe('inbound property load', () => {
  it('loads a neutral property through the same record pipeline as a lead', async () => {
    const db = await freshDb();
    const handlers = createDefaultHandlers({ secretsKey });
    const created = await executeCommand(db, 'connection.create', {
      source: 'csv', name: 'EB',
    }, ctx, handlers) as { connection_id: string };
    const inboundRecordId = newId();
    await db.insert(inboundRecords).values({
      id: inboundRecordId,
      accountId: accountA,
      connectionId: created.connection_id,
      source: 'csv',
      dedupKey: 'EB-1',
      payload: { kind: 'property', external_id: 'EB-1' },
      status: 'received',
    });

    const transformed = await executeCommand(db, 'inbound.transform', {
      inbound_record_id: inboundRecordId,
      property: {
        ref_source: 'csv',
        ref_id: 'EB-1',
        observed_at: '2026-01-01T00:00:00Z',
        kind: 'unit',
        name: 'Departamento',
        active: true,
      },
    }, ctx, handlers);
    const loaded = await executeCommand(db, 'inbound.load', {
      inbound_record_id: inboundRecordId,
    }, ctx, handlers) as { status: string; property_id?: string };

    const rows = await db.select().from(properties);

    expect(transformed).toEqual({ status: 'transformed' });
    expect(loaded.status).toBe('loaded');
    expect(loaded.property_id).toBe(rows[0]?.id);
    expect(rows[0]).toMatchObject({ refSource: 'csv', refId: 'EB-1' });
  });
});
