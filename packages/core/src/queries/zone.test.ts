import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { accountA, freshDb } from '../conversations/test-support.ts';
import { executeCommand, executeQuery } from '../index.ts';
import type { CommandContext } from '../pipeline.ts';

function context(accountId: string): CommandContext {
  return {
    accountId,
    actor: { type: 'api_key', id: 'test_key' },
    correlationId: 'zone_query_test',
    scopes: ['properties:write', 'properties:read'],
  };
}

type ListOut = {
  items: Array<{ name: string; active_properties: number; metadata?: unknown }>;
  next_cursor: string | null;
};

const property = (name: string, input: Record<string, unknown> = {}) => ({
  ref_source: 'csv', ref_id: `zone-prop-${name}`,
  kind: 'house', subtype: 'detached', name, active: true,
  ...input,
});

describe('zone.list', () => {
  let db: Db;

  beforeEach(async () => {
    db = await freshDb();
    await executeCommand(db, 'zone.upsert', {
      name: 'Polanco', members: [{ neighborhood: 'Polanco' }],
    }, context(accountA));
    await executeCommand(db, 'zone.upsert', {
      name: 'Guadalajara', members: [{ city: 'Guadalajara' }],
    }, context(accountA));
    await executeCommand(db, 'zone.upsert', {
      name: 'Occidente', members: [{ state: 'Jalisco' }, { neighborhood: 'Polanco' }],
    }, context(accountA));
    await executeCommand(db, 'zone.upsert', {
      name: 'Vacía', members: [{ state: 'Nayarit' }],
    }, context(accountA));

    await executeCommand(db, 'property.upsert', property('cdmx', {
      location: { state: 'Ciudad de México', city: 'Ciudad de México', neighborhood: 'Polanco' },
    }), context(accountA));
    const building = await executeCommand(db, 'property.upsert', property('torre', {
      kind: 'building', subtype: 'office_building',
      location: { state: 'Jalisco', city: 'Guadalajara' },
    }), context(accountA)) as { property_id: string };
    await executeCommand(db, 'property.upsert', {
      ref_source: 'csv', ref_id: 'zone-prop-unit',
      kind: 'unit', subtype: 'apartment', name: 'depto',
      parent_id: building.property_id, active: true,
    }, context(accountA));
    await executeCommand(db, 'property.upsert', property('inactiva', {
      active: false,
      location: { state: 'Jalisco', city: 'Guadalajara', neighborhood: 'Polanco' },
    }), context(accountA));
  });

  it('counts active properties per zone over inherited effective places, ordered by name', async () => {
    const result = await executeQuery(db, 'zone.list', {}, context(accountA)) as ListOut;
    expect(result.items.map((zone) => [zone.name, zone.active_properties])).toEqual([
      ['Guadalajara', 2],
      ['Occidente', 3],
      ['Polanco', 1],
      ['Vacía', 0],
    ]);
    expect(result.items[0]).not.toHaveProperty('metadata');
  });

  it('counts a property once per zone even when two members match it', async () => {
    await executeCommand(db, 'zone.upsert', {
      name: 'Doble Polanco',
      members: [{ neighborhood: 'Polanco' }, { city: 'Ciudad de México' }],
    }, context(accountA));
    const result = await executeQuery(db, 'zone.list', {}, context(accountA)) as ListOut;
    const zone = result.items.find((item) => item.name === 'Doble Polanco');
    expect(zone?.active_properties).toBe(1);
  });

  it('paginates with the cursor and returns metadata only on request', async () => {
    const first = await executeQuery(db, 'zone.list',
      { limit: 2 }, context(accountA)) as ListOut;
    expect(first.items.map((zone) => zone.name)).toEqual(['Guadalajara', 'Occidente']);
    expect(first.next_cursor).not.toBeNull();

    const second = await executeQuery(db, 'zone.list', {
      limit: 2, cursor: first.next_cursor,
      include_metadata: true,
    }, context(accountA)) as ListOut;
    expect(second.items.map((zone) => zone.name)).toEqual(['Polanco', 'Vacía']);
    expect(second.next_cursor).toBeNull();
    expect(second.items[0]?.metadata).toEqual({});
  });
});
