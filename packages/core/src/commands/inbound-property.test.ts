import { describe, expect, it } from 'vitest';
import { accountA, freshDb } from '../conversations/test-support.ts';
import { propertyExternalRefs, properties } from '../db/schema.ts';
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
      source: 'easybroker', name: 'EB',
    }, ctx, handlers) as { connection_id: string };
    const accepted = await executeCommand(db, 'inbound.accept', {
      connection_id: created.connection_id,
      payload: { kind: 'property', external_id: 'EB-1' },
    }, ctx, handlers) as { inbound_record_id: string };

    const transformed = await executeCommand(db, 'inbound.transform', {
      inbound_record_id: accepted.inbound_record_id,
      property: {
        external: {
          source: 'easybroker',
          external_id: 'EB-1',
          observed_at: '2026-01-01T00:00:00Z',
        },
        kind: 'unit',
        name: 'Departamento',
        status: 'available',
      },
    }, ctx, handlers);
    const loaded = await executeCommand(db, 'inbound.load', {
      inbound_record_id: accepted.inbound_record_id,
    }, ctx, handlers) as { status: string; property_id?: string };

    const rows = await db.select().from(properties);
    const refs = await db.select().from(propertyExternalRefs);

    expect(transformed).toEqual({ status: 'transformed' });
    expect(loaded.status).toBe('loaded');
    expect(loaded.property_id).toBe(rows[0]?.id);
    expect(refs).toHaveLength(1);
    expect(refs[0]?.externalId).toBe('EB-1');
  });
});
