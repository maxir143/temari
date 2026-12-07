import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { accountA, accountB, freshDb } from '../conversations/test-support.ts';
import { outbox } from '../db/schema.ts';
import { executeCommand, executeQuery } from '../index.ts';
import type { CommandContext } from '../pipeline.ts';

function context(accountId: string): CommandContext {
  return {
    accountId,
    actor: { type: 'api_key', id: 'test_key' },
    correlationId: 'property_test',
    scopes: ['properties:write', 'properties:read'],
  };
}

const house = (name: string, observed_at?: string) => ({
  external: { source: 'easybroker' as const, external_id: `eb-${name}`, observed_at },
  kind: 'house' as const,
  name,
  status: 'available' as const,
  latitude: 19.4,
  longitude: -99.1,
  location_labels: { city: 'Ciudad de México', neighborhood: 'Roma' },
  operations: [{ type: 'sale' as const, price: 2500000, currency: 'mxn' }],
  specs: [{ scope: 'unit' as const, key: 'bedrooms', value_number: 2, unit: 'count' }],
});

describe('inventory deep module', () => {
  let db: Db;

  beforeEach(async () => {
    db = await freshDb();
  });

  it('dedupes by source and ignores an older replay', async () => {
    const first = await executeCommand(db, 'property.upsert',
      house('One', '2026-01-02T00:00:00Z'), context(accountA)) as { property_id: string; created: boolean };
    expect(first.created).toBe(true);

    const updated = await executeCommand(db, 'property.upsert', {
      ...house('One', '2026-01-03T00:00:00Z'), name: 'One updated',
    }, context(accountA)) as { property_id: string; created: boolean; updated: boolean };
    expect(updated).toMatchObject({ property_id: first.property_id, created: false, updated: true });

    const stale = await executeCommand(db, 'property.upsert', {
      ...house('One', '2026-01-01T00:00:00Z'), name: 'Stale',
    }, context(accountA)) as { updated: boolean };
    expect(stale.updated).toBe(false);

    const row = await executeQuery(db, 'property.get', { property_id: first.property_id }, context(accountA)) as {
      name: string; operations: unknown[]; specs: unknown[];
    };
    expect(row.name).toBe('One updated');
    expect(row.operations).toHaveLength(1);
    expect(row.specs).toHaveLength(1);

    const other = await executeCommand(db, 'property.upsert', house('Two'), context(accountA)) as {
      property_id: string;
    };
    await expect(executeCommand(db, 'property.upsert', {
      ...house('One', '2026-01-04T00:00:00Z'),
      property_id: other.property_id,
    }, context(accountA))).rejects.toMatchObject({ message: 'property_ref_mismatch' });

    const rows = await db.query.properties.findMany();
    expect(rows).toHaveLength(2);
  });

  it('does not churn on an identical replay', async () => {
    const first = await executeCommand(db, 'property.upsert',
      house('Noop', '2026-01-02T00:00:00Z'), context(accountA)) as { property_id: string };
    const before = await db.query.properties.findFirst({
      where: (row, { eq }) => eq(row.id, first.property_id),
    });

    await new Promise((resolve) => setTimeout(resolve, 2));
    const replay = await executeCommand(db, 'property.upsert',
      house('Noop', '2026-01-02T00:00:00Z'), context(accountA)) as {
      updated: boolean; operations_written: number; specs_written: number;
    };
    const after = await db.query.properties.findFirst({
      where: (row, { eq }) => eq(row.id, first.property_id),
    });

    expect(replay).toMatchObject({
      updated: false, operations_written: 0, specs_written: 0,
    });
    expect(after?.updatedAt.getTime()).toBe(before?.updatedAt.getTime());
    const events = await db.select().from(outbox);
    expect(events.filter((row) => row.type === 'temari.property.updated.v1')).toEqual([]);
  });

  it('clears stored operations and specs on an empty snapshot', async () => {
    const first = await executeCommand(db, 'property.upsert',
      house('EmptyLists', '2026-01-01T00:00:00Z'), context(accountA)) as { property_id: string };

    const cleared = await executeCommand(db, 'property.upsert', {
      ...house('EmptyLists', '2026-01-02T00:00:00Z'),
      property_id: first.property_id,
      operations: [],
      specs: [],
    }, context(accountA)) as { updated: boolean };
    const stored = await executeQuery(db, 'property.get', {
      property_id: first.property_id,
    }, context(accountA)) as { operations: unknown[]; specs: unknown[] };

    expect(cleared.updated).toBe(true);
    expect(stored.operations).toEqual([]);
    expect(stored.specs).toEqual([]);
  });

  it('ignores a stale replay from a second external ref', async () => {
    const first = await executeCommand(db, 'property.upsert',
      house('Multi', '2026-01-03T00:00:00Z'), context(accountA)) as { property_id: string };

    const stale = await executeCommand(db, 'property.upsert', {
      ...house('Multi', '2026-01-02T00:00:00Z'),
      property_id: first.property_id,
      external: { source: 'csv', external_id: 'csv-multi', observed_at: '2026-01-02T00:00:00Z' },
      name: 'Old name',
    }, context(accountA)) as { updated: boolean };

    expect(stale.updated).toBe(false);
    const row = await executeQuery(db, 'property.get', { property_id: first.property_id }, context(accountA)) as {
      name: string;
    };
    expect(row.name).toBe('Multi');
  });

  it('keeps the stored status when an update omits it', async () => {
    const first = await executeCommand(db, 'property.upsert',
      house('NoStatus', '2026-01-01T00:00:00Z'), context(accountA)) as { property_id: string };

    await executeCommand(db, 'property.upsert', {
      ...house('NoStatus', '2026-01-02T00:00:00Z'),
      property_id: first.property_id,
      status: undefined,
    }, context(accountA));
    const stored = await executeQuery(db, 'property.get', {
      property_id: first.property_id,
    }, context(accountA)) as { status: string };

    expect(stored.status).toBe('available');
  });

  it('applies a lifecycle update even when detail freshness is newer', async () => {
    const first = await executeCommand(db, 'property.upsert',
      house('Lifecycle', '2026-02-01T00:00:00Z'), context(accountA)) as { property_id: string };

    const lifecycle = {
      ...house('Lifecycle'),
      property_id: first.property_id,
      status: 'closed' as const,
      external: {
        source: 'easybroker' as const,
        external_id: 'eb-Lifecycle',
        observed_at: '2026-01-15T00:00:00Z',
        metadata: { scope: 'lifecycle' },
      },
    };
    const changed = await executeCommand(db, 'property.upsert', lifecycle, context(accountA)) as {
      updated: boolean;
    };
    const stored = await executeQuery(db, 'property.get', {
      property_id: first.property_id,
    }, context(accountA)) as { status: string; operations: unknown[] };

    expect(changed.updated).toBe(true);
    expect(stored.status).toBe('closed');
    expect(stored.operations).toHaveLength(1);
  });

  it('keeps lifecycle and detail clocks separate when status creates the property', async () => {
    const external = { source: 'easybroker' as const, external_id: 'eb-lifecycle-first' };
    await executeCommand(db, 'property.upsert', {
      external: {
        ...external, observed_at: '2026-01-15T00:00:00Z', metadata: { scope: 'lifecycle' },
      },
      kind: 'house', name: 'Status first', status: 'closed',
    }, context(accountA));

    const detail = await executeCommand(db, 'property.upsert', {
      external: { ...external, observed_at: '2026-01-01T00:00:00Z' },
      kind: 'house', name: 'Detail after', status: 'available',
    }, context(accountA)) as { updated: boolean };
    const staleStatus = await executeCommand(db, 'property.upsert', {
      external: {
        ...external, observed_at: '2026-01-10T00:00:00Z', metadata: { scope: 'lifecycle' },
      },
      kind: 'house', name: 'Detail after', status: 'available',
    }, context(accountA)) as { updated: boolean };

    const stored = await executeQuery(db, 'property.get', {
      property_id: (await db.query.properties.findFirst())!.id,
    }, context(accountA)) as { status: string };

    expect(detail.updated).toBe(true);
    expect(staleStatus.updated).toBe(false);
    expect(stored.status).toBe('closed');
  });

  it('treats reordered location labels as the same value', async () => {
    const first = await executeCommand(db, 'property.upsert',
      house('Labels', '2026-01-02T00:00:00Z'), context(accountA)) as { property_id: string };

    const replay = await executeCommand(db, 'property.upsert', {
      ...house('Labels', '2026-01-02T00:00:00Z'),
      property_id: first.property_id,
      location_labels: { neighborhood: 'Roma', city: 'Ciudad de México' },
    }, context(accountA)) as { updated: boolean };

    expect(replay.updated).toBe(false);
  });

  it('keeps units as properties and inherits group specs from the building', async () => {
    const building = await executeCommand(db, 'property.upsert', {
      external: { source: 'api', external_id: 'building-1' },
      kind: 'building',
      name: 'Torre',
      status: 'available',
      specs: [
        { scope: 'group', key: 'pool', value_text: 'yes' },
        { scope: 'unit', key: 'building_only', value_text: 'x' },
      ],
    }, context(accountA)) as { property_id: string };

    const unit = await executeCommand(db, 'property.upsert', {
      external: { source: 'api', external_id: 'unit-1' },
      parent_id: building.property_id,
      kind: 'unit',
      name: 'Depto 1',
      status: 'available',
      specs: [{ scope: 'unit', key: 'bedrooms', value_number: 2 }],
    }, context(accountA)) as { property_id: string };

    const row = await executeQuery(db, 'property.get', { property_id: unit.property_id }, context(accountA)) as {
      parent_id: string; specs: Array<{ key: string; inherited: boolean }>;
    };
    expect(row.parent_id).toBe(building.property_id);
    expect(row.specs).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'pool', inherited: true }),
      expect.objectContaining({ key: 'bedrooms', inherited: false }),
    ]));
    expect(row.specs.some((spec) => spec.key === 'building_only')).toBe(false);

    const target = await executeCommand(db, 'property.upsert', house('MergeTarget'), context(accountA)) as {
      property_id: string;
    };
    await expect(executeCommand(db, 'property.merge', {
      property_id: target.property_id, source_property_id: building.property_id,
    }, context(accountA))).rejects.toMatchObject({ message: 'property_has_children' });

    await expect(executeCommand(db, 'property.upsert', {
      external: { source: 'api', external_id: 'bad-unit' },
      parent_id: building.property_id, kind: 'house', name: 'Casa dentro', status: 'draft',
    }, context(accountA))).rejects.toMatchObject({ message: 'invalid_parent' });
  });

  it('merges user-linked properties without duplicating refs or children', async () => {
    const target = await executeCommand(db, 'property.upsert', house('Target', '2026-01-01T00:00:00Z'),
      context(accountA)) as { property_id: string };
    await new Promise((resolve) => setTimeout(resolve, 5));
    const source = await executeCommand(db, 'property.upsert', {
      external: { source: 'csv', external_id: 'csv-source', observed_at: '2026-01-02T00:00:00Z' },
      kind: 'house',
      name: 'Source',
      status: 'available',
      operations: [{ type: 'rental', price: 12000, currency: 'mxn' }],
      specs: [
        { scope: 'unit', key: 'bedrooms', value_number: 3 },
        { scope: 'unit', key: 'parking', value_number: 1 },
      ],
    }, context(accountA)) as { property_id: string };

    const merged = await executeCommand(db, 'property.merge', {
      property_id: target.property_id, source_property_id: source.property_id,
    }, context(accountA)) as { moved_refs: number };
    expect(merged.moved_refs).toBe(1);

    const row = await executeQuery(db, 'property.get', { property_id: target.property_id }, context(accountA)) as {
      external_refs: unknown[]; operations: Array<{ type: string }>; specs: Array<{ key: string }>;
    };
    expect(row.external_refs).toHaveLength(2);
    expect(row.operations.map((op) => op.type).sort()).toEqual(['rental', 'sale']);
    expect(row.specs.map((spec) => spec.key).sort()).toEqual(['bedrooms', 'parking']);

    const archived = await executeQuery(db, 'property.get', { property_id: source.property_id }, context(accountA)) as {
      status: string;
    };
    expect(archived.status).toBe('closed');
  });

  it('isolates inventory by account and filters the list by source', async () => {
    const created = await executeCommand(db, 'property.upsert', house('Mine'), context(accountA)) as {
      property_id: string;
    };
    await expect(executeQuery(db, 'property.get', { property_id: created.property_id }, context(accountB)))
      .rejects.toMatchObject({ message: 'property_not_found' });

    const list = await executeQuery(db, 'property.list', { source: 'easybroker' }, context(accountA)) as {
      items: Array<{ id: string; sources: string[] }>; next_cursor: string | null;
    };
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ id: created.property_id, sources: ['easybroker'] });
    expect(list.next_cursor).toBeNull();
  });
});
