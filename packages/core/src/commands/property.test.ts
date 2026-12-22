import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { accountA, accountB, freshDb } from '../conversations/test-support.ts';
import { outbox, projects } from '../db/schema.ts';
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
  ref_source: 'csv' as const, ref_id: `eb-${name}`, observed_at,
  kind: 'house' as const,
  use: 'residential' as const,
  name,
  active: true as const,
  subtype: 'detached' as const,
  location: { latitude: 19.4, longitude: -99.1 },
  financials: { operations: [{ type: 'sale' as const, price: 2500000, currency: 'mxn' }] },
  specs: [{ scope: 'unit' as const, key: 'bedrooms', value: 2 }],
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
      name: string; financials: { operations: unknown[] }; specs: unknown[];
    };
    expect(row.name).toBe('One updated');
    expect(row.financials.operations).toHaveLength(1);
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
      financials: { operations: [] },
      specs: [],
    }, context(accountA)) as { updated: boolean };
    const stored = await executeQuery(db, 'property.get', {
      property_id: first.property_id,
    }, context(accountA)) as { financials: { operations: unknown[] }; specs: unknown[] };

    expect(cleared.updated).toBe(true);
    expect(stored.financials.operations).toEqual([]);
    expect(stored.specs).toEqual([]);
  });

  it('round-trips charges through property.get', async () => {
    const financials = {
      operations: [{ type: 'rental' as const, price: 12000, currency: 'MXN' }],
      charges: [
        { kind: 'maintenance_fee' as const, amount: 2500, currency: 'MXN', period: 'month' as const },
        { kind: 'deposit' as const, amount: 12000, currency: 'MXN', period: 'once' as const, operation: 'rental' as const },
      ],
    };
    const first = await executeCommand(db, 'property.upsert', {
      ...house('Charges', '2026-01-01T00:00:00Z'),
      financials,
    }, context(accountA)) as { property_id: string; charges_written: number };
    expect(first.charges_written).toBe(2);

    const stored = await executeQuery(db, 'property.get', {
      property_id: first.property_id,
    }, context(accountA)) as { financials: { charges: Array<Record<string, unknown>> } };
    expect(stored.financials.charges).toEqual([
      { kind: 'deposit', amount: 12000, currency: 'MXN', period: 'once', operation: 'rental' },
      { kind: 'maintenance_fee', amount: 2500, currency: 'MXN', period: 'month', operation: null },
    ]);
  });

  it('keeps charges when financials omits them and replaces the set when sent', async () => {
    const charges = [{ kind: 'maintenance_fee' as const, amount: 2500, currency: 'MXN', period: 'month' as const }];
    const first = await executeCommand(db, 'property.upsert', {
      ...house('KeepCharges', '2026-01-01T00:00:00Z'),
      financials: {
        operations: [{ type: 'sale' as const, price: 2500000, currency: 'MXN' }],
        charges,
      },
    }, context(accountA)) as { property_id: string };

    await executeCommand(db, 'property.upsert', {
      ...house('KeepCharges', '2026-01-02T00:00:00Z'),
      property_id: first.property_id,
      financials: { operations: [{ type: 'sale' as const, price: 2600000, currency: 'MXN' }] },
    }, context(accountA));
    const kept = await executeQuery(db, 'property.get', {
      property_id: first.property_id,
    }, context(accountA)) as { financials: { charges: unknown[] } };
    expect(kept.financials.charges).toHaveLength(1);

    await executeCommand(db, 'property.upsert', {
      ...house('KeepCharges', '2026-01-03T00:00:00Z'),
      property_id: first.property_id,
      financials: {
        operations: [{ type: 'sale' as const, price: 2600000, currency: 'MXN' }],
        charges: [{ kind: 'property_tax' as const, amount: 8000, currency: 'MXN', period: 'year' as const }],
      },
    }, context(accountA));
    const replaced = await executeQuery(db, 'property.get', {
      property_id: first.property_id,
    }, context(accountA)) as { financials: { charges: Array<{ kind: string }> } };
    expect(replaced.financials.charges.map((charge) => charge.kind)).toEqual(['property_tax']);
  });

  it('refuses a charge tied to an operation the property does not offer', async () => {
    await expect(executeCommand(db, 'property.upsert', {
      ...house('DepositOnSale', '2026-01-01T00:00:00Z'),
      financials: {
        operations: [{ type: 'sale' as const, price: 2500000, currency: 'MXN' }],
        charges: [{ kind: 'deposit' as const, amount: 12000, currency: 'MXN', period: 'once' as const, operation: 'rental' as const }],
      },
    }, context(accountA))).rejects.toMatchObject({ code: 'invalid_input', message: 'charge_operation_missing' });
  });

  it('never inherits charges from the parent', async () => {
    const parent = await executeCommand(db, 'property.upsert', {
      ref_source: 'csv' as const, ref_id: 'eb-FeeBuilding',
      kind: 'building' as const,
      name: 'FeeBuilding',
      active: true as const,
      financials: {
        operations: [{ type: 'rental' as const, price: 12000, currency: 'MXN' }],
        charges: [{ kind: 'maintenance_fee' as const, amount: 2500, currency: 'MXN', period: 'month' as const }],
      },
    }, context(accountA)) as { property_id: string };
    const unit = await executeCommand(db, 'property.upsert', {
      ref_source: 'csv' as const, ref_id: 'eb-fee-unit',
      kind: 'unit' as const,
      parent_id: parent.property_id,
      name: 'Fee unit',
      financials: { operations: [{ type: 'rental' as const, price: 15000, currency: 'MXN' }] },
    }, context(accountA)) as { property_id: string };

    const stored = await executeQuery(db, 'property.get', {
      property_id: unit.property_id,
    }, context(accountA)) as { financials: { charges: unknown[] } };
    expect(stored.financials.charges).toEqual([]);
  });

  it('refuses when an update drops the rental but a stored rental deposit stays', async () => {
    const first = await executeCommand(db, 'property.upsert', {
      ...house('DropRental', '2026-01-01T00:00:00Z'),
      financials: {
        operations: [{ type: 'rental' as const, price: 12000, currency: 'MXN' }],
        charges: [{ kind: 'deposit' as const, amount: 12000, currency: 'MXN', period: 'once' as const, operation: 'rental' as const }],
      },
    }, context(accountA)) as { property_id: string };

    // charges omitted ⇒ the stored deposit stays and must refuse the rental's removal
    await expect(executeCommand(db, 'property.upsert', {
      ...house('DropRental', '2026-01-02T00:00:00Z'),
      property_id: first.property_id,
      financials: { operations: [{ type: 'sale' as const, price: 2500000, currency: 'MXN' }] },
    }, context(accountA))).rejects.toMatchObject({ code: 'invalid_input', message: 'charge_operation_missing' });

    const stored = await executeQuery(db, 'property.get', {
      property_id: first.property_id,
    }, context(accountA)) as { financials: { operations: Array<{ type: string }>; charges: unknown[] } };
    // the whole command rolled back: the rental is still offered
    expect(stored.financials.operations.map((operation) => operation.type)).toEqual(['rental']);
    expect(stored.financials.charges).toHaveLength(1);
  });

  it('validates tied charges against the operations stored after the write', async () => {
    const first = await executeCommand(db, 'property.upsert', {
      ...house('TiedAfterWrite', '2026-01-01T00:00:00Z'),
      financials: { operations: [{ type: 'rental' as const, price: 12000, currency: 'MXN' }] },
    }, context(accountA)) as { property_id: string };

    // the same command drops the rental and sends a charge tied to it
    await expect(executeCommand(db, 'property.upsert', {
      ...house('TiedAfterWrite', '2026-01-02T00:00:00Z'),
      property_id: first.property_id,
      financials: {
        operations: [{ type: 'sale' as const, price: 2500000, currency: 'MXN' }],
        charges: [{ kind: 'deposit' as const, amount: 12000, currency: 'MXN', period: 'once' as const, operation: 'rental' as const }],
      },
    }, context(accountA))).rejects.toMatchObject({ code: 'invalid_input', message: 'charge_operation_missing' });
  });

  it('never touches charges on a lifecycle-scope write', async () => {
    const first = await executeCommand(db, 'property.upsert', {
      ...house('LifecycleCharges', '2026-01-02T00:00:00Z'),
      financials: {
        operations: [{ type: 'sale' as const, price: 2500000, currency: 'MXN' }],
        charges: [{ kind: 'property_tax' as const, amount: 8000, currency: 'MXN', period: 'year' as const }],
      },
    }, context(accountA)) as { property_id: string };

    const lifecycle = {
      ...house('LifecycleCharges'),
      property_id: first.property_id,
      active: false as const,
      ref_source: 'csv' as const,
      ref_id: 'eb-LifecycleCharges',
      observed_at: '2026-01-03T00:00:00Z',
      observed_scope: 'lifecycle',
      financials: { operations: [] },
    };
    const changed = await executeCommand(db, 'property.upsert', lifecycle, context(accountA)) as {
      updated: boolean;
    };
    const stored = await executeQuery(db, 'property.get', {
      property_id: first.property_id,
    }, context(accountA)) as {
      active: boolean; financials: { operations: unknown[]; charges: Array<{ kind: string }> };
    };

    expect(changed.updated).toBe(true);
    expect(stored.active).toBe(false);
    expect(stored.financials.operations).toHaveLength(1);
    expect(stored.financials.charges.map((charge) => charge.kind)).toEqual(['property_tax']);
  });

  it('keeps the stored operations when financials sends only charges', async () => {
    const first = await executeCommand(db, 'property.upsert', house('ChargesOnly'), context(accountA)) as {
      property_id: string;
    };
    await executeCommand(db, 'property.upsert', {
      ...house('ChargesOnly', '2026-01-02T00:00:00Z'),
      property_id: first.property_id,
      financials: {
        charges: [{ kind: 'maintenance_fee' as const, amount: 2500, currency: 'MXN', period: 'month' as const }],
      },
    }, context(accountA));

    const row = await executeQuery(db, 'property.get', { property_id: first.property_id }, context(accountA)) as {
      financials: { operations: unknown[]; charges: unknown[] };
    };
    expect(row.financials.operations).toHaveLength(1);
    expect(row.financials.charges).toHaveLength(1);
  });

  it('ignores a stale detail replay', async () => {
    const first = await executeCommand(db, 'property.upsert',
      house('Multi', '2026-01-03T00:00:00Z'), context(accountA)) as { property_id: string };

    const stale = await executeCommand(db, 'property.upsert', {
      ...house('Multi', '2026-01-02T00:00:00Z'),
      property_id: first.property_id,
      name: 'Old name',
    }, context(accountA)) as { updated: boolean };

    expect(stale.updated).toBe(false);
    const row = await executeQuery(db, 'property.get', { property_id: first.property_id }, context(accountA)) as {
      name: string;
    };
    expect(row.name).toBe('Multi');
  });

  it('keeps the stored active flag when an update omits it', async () => {
    const first = await executeCommand(db, 'property.upsert',
      house('NoStatus', '2026-01-01T00:00:00Z'), context(accountA)) as { property_id: string };

    await executeCommand(db, 'property.upsert', {
      ...house('NoStatus', '2026-01-02T00:00:00Z'),
      property_id: first.property_id,
      active: undefined,
    }, context(accountA));
    const stored = await executeQuery(db, 'property.get', {
      property_id: first.property_id,
    }, context(accountA)) as { active: boolean };

    expect(stored.active).toBe(true);
  });

  it('a property created without active starts inactive', async () => {
    const first = await executeCommand(db, 'property.upsert', {
      ref_source: 'csv' as const, ref_id: 'eb-silent',
      kind: 'house' as const,
      name: 'Silent',
    }, context(accountA)) as { property_id: string };
    const stored = await executeQuery(db, 'property.get', {
      property_id: first.property_id,
    }, context(accountA)) as { active: boolean };

    expect(stored.active).toBe(false);
  });

  it('a new property without address_private stores it private', async () => {
    const first = await executeCommand(db, 'property.upsert', {
      ...house('PrivateByDefault', '2026-01-01T00:00:00Z'),
      location: { address: 'Calle 5 #12, int. 3' },
    }, context(accountA)) as { property_id: string };
    const stored = await executeQuery(db, 'property.get', {
      property_id: first.property_id,
    }, context(accountA)) as { location: { address: string | null; address_private: boolean } };

    expect(stored.location).toMatchObject({ address: 'Calle 5 #12, int. 3', address_private: true });
  });

  it('an update omitting address_private keeps the stored flag', async () => {
    const first = await executeCommand(db, 'property.upsert', {
      ...house('PrivateKept', '2026-01-01T00:00:00Z'),
      location: { address: 'Calle 5 #12, int. 3' },
    }, context(accountA)) as { property_id: string };

    await executeCommand(db, 'property.upsert', {
      ...house('PrivateKept', '2026-01-02T00:00:00Z'),
      property_id: first.property_id,
      location: { latitude: 19.4, longitude: -99.1 },
    }, context(accountA));
    const stored = await executeQuery(db, 'property.get', {
      property_id: first.property_id,
    }, context(accountA)) as { location: { address_private: boolean } };

    expect(stored.location.address_private).toBe(true);
  });

  it('an address_private patch publishes the address and a null clears it', async () => {
    const first = await executeCommand(db, 'property.upsert', {
      ...house('Publishable', '2026-01-01T00:00:00Z'),
      location: { latitude: 19.4, longitude: -99.1, address: 'Calle 5 #12, int. 3' },
    }, context(accountA)) as { property_id: string };

    await executeCommand(db, 'property.upsert', {
      ...house('Publishable', '2026-01-02T00:00:00Z'),
      property_id: first.property_id,
      location: { address_private: false },
    }, context(accountA));
    let stored = await executeQuery(db, 'property.get', {
      property_id: first.property_id,
    }, context(accountA)) as { location: { address_private: boolean } };
    expect(stored.location.address_private).toBe(false);

    await executeCommand(db, 'property.upsert', {
      ...house('Publishable', '2026-01-03T00:00:00Z'),
      property_id: first.property_id,
      location: { address: null },
    }, context(accountA));
    stored = await executeQuery(db, 'property.get', {
      property_id: first.property_id,
    }, context(accountA)) as {
      location: { address: string | null; address_private: boolean; latitude: number | null };
    };
    expect(stored.location).toMatchObject({ address: null, address_private: false, latitude: 19.4 });
  });

  it('keeps omitted place names, clears null ones and reports location on the update event', async () => {
    const created = await executeCommand(db, 'property.upsert', {
      ...house('Places', '2026-01-01T00:00:00Z'),
      location: {
        latitude: 19.4, longitude: -99.1,
        state: 'Ciudad de México', city: 'Ciudad de México', neighborhood: 'Del Valle',
      },
    }, context(accountA)) as { property_id: string };

    await executeCommand(db, 'property.upsert', {
      ...house('Places', '2026-01-02T00:00:00Z'),
      property_id: created.property_id,
      location: { latitude: 19.4, longitude: -99.1 },
    }, context(accountA));
    let stored = await executeQuery(db, 'property.get', {
      property_id: created.property_id,
    }, context(accountA)) as {
      location: { state: string | null; city: string | null; neighborhood: string | null };
    };
    expect(stored.location).toMatchObject({
      state: 'Ciudad de México', city: 'Ciudad de México', neighborhood: 'Del Valle',
    });

    const cleared = await executeCommand(db, 'property.upsert', {
      ...house('Places', '2026-01-03T00:00:00Z'),
      property_id: created.property_id,
      location: { state: 'Jalisco', city: null, neighborhood: null },
    }, context(accountA)) as { updated: boolean };
    expect(cleared.updated).toBe(true);
    stored = await executeQuery(db, 'property.get', {
      property_id: created.property_id,
    }, context(accountA)) as {
      location: { state: string | null; city: string | null; neighborhood: string | null };
    };
    expect(stored.location).toMatchObject({ state: 'Jalisco', city: null, neighborhood: null });

    const events = await db.select().from(outbox);
    const updatedEvents = events.filter((row) => row.type === 'temari.property.updated.v1');
    expect(updatedEvents.at(-1)?.envelope.data).toEqual({
      property_id: created.property_id,
      ref_source: 'csv',
      ref_id: 'eb-Places',
      fields: ['location'],
    });
  });

  it('a unit without own coordinates and address inherits the parent address with its private flag', async () => {
    const building = await executeCommand(db, 'property.upsert', {
      ref_source: 'api' as const, ref_id: 'bld-inherit',
      kind: 'building' as const,
      name: 'Torre',
      active: true as const,
      location: {
        latitude: 19.4, longitude: -99.1,
        address: 'Av. Reforma 222, Torre B', address_private: true,
      },
    }, context(accountA)) as { property_id: string };
    const unit = await executeCommand(db, 'property.upsert', {
      ref_source: 'api' as const, ref_id: 'unit-inherit',
      parent_id: building.property_id,
      kind: 'unit' as const,
      name: 'Depto 12',
      active: true as const,
    }, context(accountA)) as { property_id: string };

    const row = await executeQuery(db, 'property.get', { property_id: unit.property_id }, context(accountA)) as {
      location: { address: string | null; address_private: boolean; latitude: number | null };
      location_inherited: boolean;
    };
    expect(row.location).toMatchObject({
      latitude: 19.4, address: 'Av. Reforma 222, Torre B', address_private: true,
    });
    expect(row.location_inherited).toBe(true);
  });

  it('applies a lifecycle update even when detail freshness is newer', async () => {
    const first = await executeCommand(db, 'property.upsert',
      house('Lifecycle', '2026-02-01T00:00:00Z'), context(accountA)) as { property_id: string };

    const lifecycle = {
      ...house('Lifecycle'),
      property_id: first.property_id,
      active: false as const,
      ref_source: 'csv' as const,
      ref_id: 'eb-Lifecycle',
      observed_at: '2026-01-15T00:00:00Z',
      observed_scope: 'lifecycle',
    };
    const changed = await executeCommand(db, 'property.upsert', lifecycle, context(accountA)) as {
      updated: boolean;
    };
    const stored = await executeQuery(db, 'property.get', {
      property_id: first.property_id,
    }, context(accountA)) as { active: boolean; financials: { operations: unknown[] } };

    expect(changed.updated).toBe(true);
    expect(stored.active).toBe(false);
    expect(stored.financials.operations).toHaveLength(1);
  });

  it('keeps lifecycle and detail clocks separate when active creates the property', async () => {
    const ref = { ref_source: 'csv' as const, ref_id: 'eb-lifecycle-first' };
    await executeCommand(db, 'property.upsert', {
      ...ref, observed_at: '2026-01-15T00:00:00Z', observed_scope: 'lifecycle',
      kind: 'house', name: 'Status first', active: false,
    }, context(accountA));

    const detail = await executeCommand(db, 'property.upsert', {
      ...ref, observed_at: '2026-01-01T00:00:00Z',
      kind: 'house', name: 'Detail after', active: true,
    }, context(accountA)) as { updated: boolean };
    const staleStatus = await executeCommand(db, 'property.upsert', {
      ...ref, observed_at: '2026-01-10T00:00:00Z', observed_scope: 'lifecycle',
      kind: 'house', name: 'Detail after', active: true,
    }, context(accountA)) as { updated: boolean };

    const stored = await executeQuery(db, 'property.get', {
      property_id: (await db.query.properties.findFirst())!.id,
    }, context(accountA)) as { active: boolean };

    expect(detail.updated).toBe(true);
    expect(staleStatus.updated).toBe(false);
    expect(stored.active).toBe(false);
  });

  it('keeps units as properties and inherits group specs from the building', async () => {
    const building = await executeCommand(db, 'property.upsert', {
      ref_source: 'api', ref_id: 'building-1',
      kind: 'building',
      name: 'Torre',
      active: true,
      specs: [
        { scope: 'group', key: 'pool', value: true },
        { scope: 'unit', key: 'furnishing', value: 'unfurnished' },
      ],
    }, context(accountA)) as { property_id: string };

    const unit = await executeCommand(db, 'property.upsert', {
      ref_source: 'api', ref_id: 'unit-1',
      parent_id: building.property_id,
      kind: 'unit',
      name: 'Depto 1',
      active: true,
      specs: [{ scope: 'unit', key: 'bedrooms', value: 2 }],
    }, context(accountA)) as { property_id: string };

    const row = await executeQuery(db, 'property.get', { property_id: unit.property_id }, context(accountA)) as {
      parent_id: string; specs: Array<{ key: string; inherited: boolean }>;
    };
    expect(row.parent_id).toBe(building.property_id);
    expect(row.specs).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'pool', inherited: true }),
      expect.objectContaining({ key: 'bedrooms', inherited: false }),
    ]));
    expect(row.specs.some((spec) => spec.key === 'furnishing')).toBe(false);

    await expect(executeCommand(db, 'property.upsert', {
      ref_source: 'api', ref_id: 'bad-unit',
      parent_id: building.property_id, kind: 'house', name: 'Casa dentro', active: false,
    }, context(accountA))).rejects.toMatchObject({ message: 'invalid_parent' });
  });

  it('accepts a unit under a development and refuses a house under a building', async () => {
    const development = await executeCommand(db, 'property.upsert', {
      ref_source: 'api', ref_id: 'dev-1',
      kind: 'development',
      name: 'Fracc',
      active: true,
    }, context(accountA)) as { property_id: string };

    const unit = await executeCommand(db, 'property.upsert', {
      ref_source: 'api', ref_id: 'dev-unit-1',
      parent_id: development.property_id,
      kind: 'unit',
      name: 'Casa modelo',
      active: true,
    }, context(accountA)) as { property_id: string };
    const row = await executeQuery(db, 'property.get',
      { property_id: unit.property_id }, context(accountA)) as { parent_id: string };
    expect(row.parent_id).toBe(development.property_id);

    const building = await executeCommand(db, 'property.upsert', {
      ref_source: 'api', ref_id: 'bld-1',
      kind: 'building',
      name: 'Torre',
      active: true,
    }, context(accountA)) as { property_id: string };
    await expect(executeCommand(db, 'property.upsert', {
      ref_source: 'api', ref_id: 'bad-house',
      parent_id: building.property_id, kind: 'house', name: 'Casa dentro', active: false,
    }, context(accountA))).rejects.toMatchObject({ message: 'invalid_parent' });
  });

  it('refuses unit project membership and unknown projects', async () => {
    await expect(executeCommand(db, 'property.upsert', {
      ref_source: 'api', ref_id: 'unit-proj',
      kind: 'unit',
      name: 'Depto',
      active: true,
      project_id: '01900000-0000-7000-8000-000000000001',
    }, context(accountA))).rejects.toMatchObject({ message: 'invalid_project_member' });

    await expect(executeCommand(db, 'property.upsert', {
      ref_source: 'api', ref_id: 'house-proj',
      kind: 'house',
      name: 'Casa',
      active: true,
      project_id: '01900000-0000-7000-8000-000000000002',
    }, context(accountA))).rejects.toMatchObject({ message: 'project_not_found' });
  });

  it('refuses a project for a building that keeps its stored parent', async () => {
    const project = await executeCommand(db, 'project.upsert', {
      name: 'Torres del Sol',
    }, context(accountA)) as { project_id: string };
    const development = await executeCommand(db, 'property.upsert', {
      ref_source: 'api', ref_id: 'proj-parent-dev',
      kind: 'development', name: 'Fracc', active: true,
    }, context(accountA)) as { property_id: string };
    const building = await executeCommand(db, 'property.upsert', {
      ref_source: 'api', ref_id: 'proj-parent-bld',
      parent_id: development.property_id, kind: 'building', name: 'Torre', active: true,
    }, context(accountA)) as { property_id: string };

    // parent_id stays stored on update, so the project assignment has a parent to refuse.
    await expect(executeCommand(db, 'property.upsert', {
      property_id: building.property_id, kind: 'building', name: 'Torre',
      active: true, project_id: project.project_id,
    }, context(accountA))).rejects.toMatchObject({ message: 'invalid_project_member' });
  });

  it('stores monthly and nightly rentals for one property without churn', async () => {
    const financials = { operations: [
      { type: 'rental' as const, price: 12000, currency: 'mxn' },
      { type: 'rental' as const, price: 800, currency: 'mxn', rental_period: 'night' as const },
    ] };
    const created = await executeCommand(db, 'property.upsert', {
      ...house('Rentals', '2026-01-01T00:00:00Z'),
      financials,
    }, context(accountA)) as { property_id: string; operations_written: number };
    expect(created.operations_written).toBe(2);

    const row = await executeQuery(db, 'property.get',
      { property_id: created.property_id }, context(accountA)) as {
      financials: { operations: Array<{ type: string; rental_period: string | null; price: number }> };
    };
    expect(row.financials.operations).toEqual([
      expect.objectContaining({ type: 'rental', rental_period: 'month', price: 12000 }),
      expect.objectContaining({ type: 'rental', rental_period: 'night', price: 800 }),
    ]);

    const replay = await executeCommand(db, 'property.upsert', {
      ...house('Rentals', '2026-01-01T00:00:00Z'),
      property_id: created.property_id,
      financials,
    }, context(accountA)) as { updated: boolean; operations_written: number };
    expect(replay).toMatchObject({ updated: false, operations_written: 0 });
  });

  it('round-trips a boolean spec', async () => {
    const created = await executeCommand(db, 'property.upsert', {
      ref_source: 'api', ref_id: 'bool-1',
      kind: 'unit',
      name: 'Depto',
      active: true,
      specs: [{ scope: 'unit', key: 'terrace', value: true }],
    }, context(accountA)) as { property_id: string };

    const row = await executeQuery(db, 'property.get',
      { property_id: created.property_id }, context(accountA)) as {
      specs: Array<{ key: string; value: unknown; inherited: boolean }>;
    };
    expect(row.specs).toEqual([
      expect.objectContaining({ key: 'terrace', value: true, inherited: false }),
    ]);
  });

  it('reads parent delivery and location for a unit without its own', async () => {
    const development = await executeCommand(db, 'property.upsert', {
      ref_source: 'api', ref_id: 'dev-loc',
      kind: 'development',
      name: 'Fracc',
      active: true,
      location: { latitude: 20.5, longitude: -103.3, address: 'Fracc Las Palmas' },
      delivery: { stage: 'presale' as const },
    }, context(accountA)) as { property_id: string };
    const unit = await executeCommand(db, 'property.upsert', {
      ref_source: 'api', ref_id: 'dev-unit-loc',
      parent_id: development.property_id,
      kind: 'unit',
      name: 'Depto 2',
      active: true,
    }, context(accountA)) as { property_id: string };

    const row = await executeQuery(db, 'property.get',
      { property_id: unit.property_id }, context(accountA)) as {
      location: { latitude: number | null; address: string | null };
      location_inherited: boolean;
      delivery: { stage: string; inherited: boolean } | null;
    };
    expect(row.location).toMatchObject({ latitude: 20.5, address: 'Fracc Las Palmas' });
    expect(row.location_inherited).toBe(true);
    expect(row.delivery).toMatchObject({ stage: 'presale', inherited: true });
  });

  it('reports location_inherited false when the parent has no location', async () => {
    const development = await executeCommand(db, 'property.upsert', {
      ref_source: 'api', ref_id: 'dev-noloc',
      kind: 'development',
      name: 'Fracc sin ubicación',
      active: true,
    }, context(accountA)) as { property_id: string };
    const unit = await executeCommand(db, 'property.upsert', {
      ref_source: 'api', ref_id: 'dev-unit-noloc',
      parent_id: development.property_id,
      kind: 'unit',
      name: 'Depto 3',
      active: true,
    }, context(accountA)) as { property_id: string };

    const row = await executeQuery(db, 'property.get',
      { property_id: unit.property_id }, context(accountA)) as {
      location: { latitude: number | null; address: string | null };
      location_inherited: boolean;
    };
    expect(row.location).toMatchObject({ latitude: null, address: null });
    expect(row.location_inherited).toBe(false);
  });

  it('uses its own address and reports location_inherited false', async () => {
    const development = await executeCommand(db, 'property.upsert', {
      ref_source: 'api', ref_id: 'dev-ownloc',
      kind: 'development',
      name: 'Fracc con ubicación',
      active: true,
      location: { latitude: 20.5, longitude: -103.3 },
    }, context(accountA)) as { property_id: string };
    const unit = await executeCommand(db, 'property.upsert', {
      ref_source: 'api', ref_id: 'dev-unit-ownloc',
      parent_id: development.property_id,
      kind: 'unit',
      name: 'Depto 4',
      active: true,
      location: { address: 'Av. Vallarta 1234, Zapopan' },
    }, context(accountA)) as { property_id: string };

    const row = await executeQuery(db, 'property.get',
      { property_id: unit.property_id }, context(accountA)) as {
      location: { latitude: number | null; address: string | null };
      location_inherited: boolean;
    };
    expect(row.location).toMatchObject({ latitude: null, address: 'Av. Vallarta 1234, Zapopan' });
    expect(row.location_inherited).toBe(false);
  });

  it('clears delivery when the group is null', async () => {
    const created = await executeCommand(db, 'property.upsert', {
      ref_source: 'api', ref_id: 'del-1',
      kind: 'house',
      name: 'Casa',
      active: true,
      delivery: { stage: 'ready' as const },
    }, context(accountA)) as { property_id: string };

    await executeCommand(db, 'property.upsert', {
      ref_source: 'api', ref_id: 'del-1', observed_at: '2026-02-02T00:00:00Z',
      property_id: created.property_id,
      kind: 'house',
      name: 'Casa',
      active: true,
      delivery: null,
    }, context(accountA));

    const row = await executeQuery(db, 'property.get',
      { property_id: created.property_id }, context(accountA)) as { delivery: unknown };
    expect(row.delivery).toBeNull();
  });

  it('stores day precision for a date delivered without one', async () => {
    const created = await executeCommand(db, 'property.upsert', {
      ref_source: 'csv', ref_id: 'del-day',
      kind: 'house',
      name: 'Casa',
      active: true,
      delivery: { stage: 'presale' as const, date: '2027-03-15' },
    }, context(accountA)) as { property_id: string };

    const row = await executeQuery(db, 'property.get',
      { property_id: created.property_id }, context(accountA)) as {
      delivery: { date: string | null; date_precision: string | null } | null;
    };
    expect(row.delivery).toMatchObject({ date: '2027-03-15', date_precision: 'day' });
  });

  it('isolates inventory by account and filters the list by ref_source', async () => {
    const created = await executeCommand(db, 'property.upsert', house('Mine'), context(accountA)) as {
      property_id: string;
    };
    await expect(executeQuery(db, 'property.get', { property_id: created.property_id }, context(accountB)))
      .rejects.toMatchObject({ message: 'property_not_found' });

    const list = await executeQuery(db, 'property.list', { ref_source: 'csv' }, context(accountA)) as {
      items: Array<{ id: string; ref_source: string | null; ref_id: string | null }>;
      next_cursor: string | null;
    };
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({
      id: created.property_id, ref_source: 'csv', ref_id: 'eb-Mine',
    });
    expect(list.next_cursor).toBeNull();
  });

  it('filters the list by use, subtype and project', async () => {
    await executeCommand(db, 'property.upsert', house('Filter'), context(accountA)) as {
      property_id: string;
    };
    await executeCommand(db, 'property.upsert', {
      ref_source: 'csv', ref_id: 'eb-shop',
      kind: 'house',
      use: 'commercial',
      name: 'Shop',
      active: true,
    }, context(accountA)) as { property_id: string };

    const byUse = await executeQuery(db, 'property.list', { use: 'commercial' }, context(accountA)) as {
      items: Array<{ id: string; use: string }>;
    };
    expect(byUse.items).toHaveLength(1);
    expect(byUse.items[0]!.use).toBe('commercial');

    const bySubtype = await executeQuery(db, 'property.list', { subtype: 'detached' }, context(accountA)) as {
      items: Array<{ id: string }>;
    };
    expect(bySubtype.items).toHaveLength(1);

    // fixture: project commands land in a later iteration, so the row is inserted directly
    const inserted = await db.insert(projects)
      .values({ id: crypto.randomUUID(), accountId: accountA, name: 'Fracc' }).returning();
    const project = inserted[0]!;
    const inProject = await executeCommand(db, 'property.upsert', {
      ...house('InProject'),
      project_id: project.id,
    }, context(accountA)) as { property_id: string };

    const byProject = await executeQuery(db, 'property.list', { project_id: project.id }, context(accountA)) as {
      items: Array<{ id: string }>;
    };
    expect(byProject.items).toHaveLength(1);
    expect(byProject.items[0]!.id).toBe(inProject.property_id);
  });

  it('dedupes by ref within an account and keeps the same ref in another account separate', async () => {
    const first = await executeCommand(db, 'property.upsert',
      house('ByRef', '2026-01-01T00:00:00Z'), context(accountA)) as {
      property_id: string; created: boolean;
    };
    const second = await executeCommand(db, 'property.upsert', {
      ...house('ByRef', '2026-01-02T00:00:00Z'), name: 'ByRef updated',
    }, context(accountA)) as { property_id: string; created: boolean; updated: boolean };
    expect(first.created).toBe(true);
    expect(second).toMatchObject({ property_id: first.property_id, created: false, updated: true });

    const otherAccount = await executeCommand(db, 'property.upsert',
      house('ByRef'), context(accountB)) as { property_id: string; created: boolean };
    expect(otherAccount.created).toBe(true);
    expect(otherAccount.property_id).not.toBe(first.property_id);
    expect(await db.query.properties.findMany()).toHaveLength(2);
  });

  it('creates a property with neither property_id nor ref', async () => {
    const created = await executeCommand(db, 'property.upsert', {
      kind: 'house',
      name: 'Sin ref',
      active: true,
    }, context(accountA)) as { property_id: string; created: boolean };
    expect(created.created).toBe(true);
    const row = await executeQuery(db, 'property.get', {
      property_id: created.property_id,
    }, context(accountA)) as { name: string; ref_source: string | null; ref_id: string | null };
    expect(row).toMatchObject({ name: 'Sin ref', ref_source: null, ref_id: null });
  });

  it('attaches a ref to a property that has none and refuses a different stored ref', async () => {
    const created = await executeCommand(db, 'property.upsert', {
      kind: 'house', name: 'No ref', active: true,
    }, context(accountA)) as { property_id: string };

    await executeCommand(db, 'property.upsert', {
      property_id: created.property_id, ref_source: 'manual', ref_id: 'm-1',
      kind: 'house', name: 'No ref', active: true,
    }, context(accountA));
    const row = await executeQuery(db, 'property.get', {
      property_id: created.property_id,
    }, context(accountA)) as { ref_source: string | null; ref_id: string | null };
    expect(row).toMatchObject({ ref_source: 'manual', ref_id: 'm-1' });

    await expect(executeCommand(db, 'property.upsert', {
      property_id: created.property_id, ref_source: 'manual', ref_id: 'm-2',
      kind: 'house', name: 'No ref', active: true,
    }, context(accountA))).rejects.toMatchObject({
      code: 'invalid_input', message: 'property_ref_mismatch',
    });
  });

  it('merges metadata patches on update and returns metadata only when asked', async () => {
    const created = await executeCommand(db, 'property.upsert', {
      ref_source: 'api', ref_id: 'meta-1',
      kind: 'house', name: 'Meta', active: true, metadata: { a: 1, b: 2, gone: null },
    }, context(accountA)) as { property_id: string };
    const stored = await db.query.properties.findFirst({
      where: (row, { eq }) => eq(row.id, created.property_id),
    });
    expect(stored?.metadata).toEqual({ a: 1, b: 2 });

    const without = await executeQuery(db, 'property.get', {
      property_id: created.property_id,
    }, context(accountA)) as Record<string, unknown>;
    expect(without).not.toHaveProperty('metadata');
    const withMeta = await executeQuery(db, 'property.get', {
      property_id: created.property_id, include_metadata: true,
    }, context(accountA)) as { metadata: Record<string, unknown> };
    expect(withMeta.metadata).toEqual({ a: 1, b: 2 });

    await executeCommand(db, 'property.upsert', {
      property_id: created.property_id,
      kind: 'house', name: 'Meta', active: true, metadata: { a: null, c: 3 },
    }, context(accountA));
    const patched = await executeQuery(db, 'property.get', {
      property_id: created.property_id, include_metadata: true,
    }, context(accountA)) as { metadata: Record<string, unknown> };
    expect(patched.metadata).toEqual({ b: 2, c: 3 });

    const list = await executeQuery(db, 'property.list', {}, context(accountA)) as {
      items: Array<Record<string, unknown>>;
    };
    expect(list.items[0]).not.toHaveProperty('metadata');
    const listWith = await executeQuery(db, 'property.list', {
      include_metadata: true,
    }, context(accountA)) as { items: Array<{ metadata?: unknown }> };
    expect(listWith.items[0]?.metadata).toEqual({ b: 2, c: 3 });
  });

  it('carries ref fields on property.ingested and property.updated events', async () => {
    const created = await executeCommand(db, 'property.upsert', {
      ref_source: 'api', ref_id: 'evt-1',
      kind: 'house', name: 'Evento', active: true,
      metadata: { marker: 'never-events' },
    }, context(accountA)) as { property_id: string };
    const update = await executeCommand(db, 'property.upsert', {
      property_id: created.property_id,
      kind: 'house', name: 'Evento 2', active: true,
      metadata: { marker: 'never-events', extra: 1 },
    }, context(accountA)) as { updated: boolean };
    expect(update.updated).toBe(true);

    const events = await db.select().from(outbox);
    const ingested = events.find((row) => row.type === 'temari.property.ingested.v1');
    expect(ingested?.envelope.data).toEqual({
      property_id: created.property_id, ref_source: 'api', ref_id: 'evt-1',
    });
    expect(JSON.stringify(ingested?.envelope.data)).not.toContain('never-events');
    const updatedEvent = events.find((row) => row.type === 'temari.property.updated.v1');
    expect(updatedEvent?.envelope.data).toEqual({
      property_id: created.property_id, ref_source: 'api', ref_id: 'evt-1', fields: ['name', 'metadata'],
    });
    expect(JSON.stringify(updatedEvent?.envelope.data)).not.toContain('never-events');
  });

  it('stores property media in order, keeps omitted media, replaces it and clears with []', async () => {
    const firstLinks = [
      { type: 'image' as const, url: 'https://cdn.example.com/sala.jpg', text: 'Sala' },
      {
        type: 'video' as const,
        url: 'https://cdn.example.com/recorrido.mp4',
        text: 'Recorrido',
        metadata: { length_s: 42 },
      },
    ];
    const created = await executeCommand(db, 'property.upsert', {
      ...house('Media', '2026-01-02T00:00:00Z'),
      media: firstLinks,
    }, context(accountA)) as { property_id: string };

    const get = () => executeQuery(db, 'property.get', {
      property_id: created.property_id,
    }, context(accountA)) as Promise<{ media: unknown[] }>;
    expect((await get()).media).toEqual(firstLinks);

    await executeCommand(db, 'property.upsert', {
      property_id: created.property_id,
      kind: 'house',
      name: 'Media renombrada',
    }, context(accountA));
    expect((await get()).media).toEqual(firstLinks);

    const reordered = [
      { type: 'web_page' as const, url: 'https://cdn.example.com/ficha', text: 'Ficha' },
      firstLinks[0]!,
    ];
    await executeCommand(db, 'property.upsert', {
      property_id: created.property_id,
      kind: 'house',
      name: 'Media renombrada',
      media: reordered,
    }, context(accountA));
    expect((await get()).media).toEqual(reordered);

    const updated = (await db.select().from(outbox))
      .filter((row) => row.type === 'temari.property.updated.v1')
      .map((row) => row.envelope.data as { fields: string[] });
    expect(updated.some((event) => event.fields.includes('media'))).toBe(true);

    await executeCommand(db, 'property.upsert', {
      property_id: created.property_id,
      kind: 'house',
      name: 'Media renombrada',
      media: [],
    }, context(accountA));
    expect((await get()).media).toEqual([]);

    await expect(executeCommand(db, 'property.upsert', {
      ...house('Media duplicada'),
      media: [firstLinks[0]!, firstLinks[0]!],
    }, context(accountA))).rejects.toMatchObject({ code: 'invalid_input' });
  });
});
