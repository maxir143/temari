import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { accountA, accountB, freshDb } from '../conversations/test-support.ts';
import { executeCommand, executeQuery } from '../index.ts';
import type { CommandContext } from '../pipeline.ts';

function context(accountId: string): CommandContext {
  return {
    accountId,
    actor: { type: 'api_key', id: 'test_key' },
    correlationId: 'property_query_test',
    scopes: ['properties:write', 'properties:read'],
  };
}

const unit = (name: string, extra: Record<string, unknown> = {}) => ({
   ref_source: 'csv', ref_id: name ,
  kind: 'unit',
  use: 'residential',
  subtype: 'apartment',
  name,
  active: true,
  location: { address: `Colonia ${name}` },
  financials: { operations: [{ type: 'sale', price: 2_000_000, currency: 'mxn' }] },
  specs: [{ scope: 'unit', key: 'bedrooms', value: 2 }],
  ...extra,
});

async function seedDevelopment(db: Db, accountId: string): Promise<string> {
  const dev = await executeCommand(db, 'property.upsert', {
     ref_source: 'csv', ref_id: 'dev' ,
    kind: 'development',
    use: 'residential',
    name: 'Fraccionamiento',
    active: true,
  }, context(accountId)) as { property_id: string };

  for (const [name, active, price] of [
    ['unit-a', true, 2_000_000],
    ['unit-b', true, 3_000_000],
    ['unit-c', false, 1_000_000],
  ] as const) {
    await executeCommand(db, 'property.upsert', unit(name, {
      parent_id: dev.property_id,
      active,
      financials: { operations: [{ type: 'sale', price, currency: 'mxn' }] },
    }), context(accountId));
  }
  return dev.property_id;
}

describe('property.get rollup', () => {
  let db: Db;

  beforeEach(async () => {
    db = await freshDb();
  });

  it('an inactive child is excluded from units_available and from_prices; prices are the lowest per offer', async () => {
    const developmentId = await seedDevelopment(db, accountA);
    const result = await executeQuery(db, 'property.get',
      { property_id: developmentId }, context(accountA)) as {
      rollup: {
        units_total: number; units_available: number;
        from_prices: Array<{ type: string; rental_period: string | null; price: number; currency: string }>;
      } | null;
    };

    expect(result.rollup).toEqual({
      units_total: 3,
      units_available: 2,
      from_prices: [{ type: 'sale', rental_period: null, price: 2_000_000, currency: 'MXN', price_basis: 'total' }],
    });
  });

  it('a unit with sale and monthly rental counts once; an available unit without operations counts', async () => {
    const dev = await executeCommand(db, 'property.upsert', {
       ref_source: 'csv', ref_id: 'dev2' ,
      kind: 'development',
      use: 'residential',
      name: 'Dev dos ofertas',
      active: true,
    }, context(accountA)) as { property_id: string };

    await executeCommand(db, 'property.upsert', unit('dual-unit', {
       ref_source: 'csv', ref_id: 'dual-unit' ,
      parent_id: dev.property_id,
      financials: { operations: [
        { type: 'sale', price: 2_000_000, currency: 'mxn' },
        { type: 'rental', rental_period: 'month', price: 15_000, currency: 'mxn' },
      ] },
    }), context(accountA));
    await executeCommand(db, 'property.upsert', unit('bare-unit', {
       ref_source: 'csv', ref_id: 'bare-unit' ,
      parent_id: dev.property_id,
      financials: { operations: [] },
    }), context(accountA));

    const result = await executeQuery(db, 'property.get',
      { property_id: dev.property_id }, context(accountA)) as {
      rollup: {
        units_total: number; units_available: number;
        from_prices: Array<{ type: string; rental_period: string | null; price: number; currency: string }>;
      } | null;
    };

    expect(result.rollup?.units_total).toBe(2);
    expect(result.rollup?.units_available).toBe(2);
    expect(result.rollup?.from_prices).toEqual(expect.arrayContaining([
      { type: 'sale', rental_period: null, price: 2_000_000, currency: 'MXN', price_basis: 'total' },
      { type: 'rental', rental_period: 'month', price: 15_000, currency: 'MXN', price_basis: 'total' },
    ]));
  });

  it('an on-request child never feeds from_prices but still counts as available', async () => {
    const dev = await executeCommand(db, 'property.upsert', {
       ref_source: 'csv', ref_id: 'dev-poa' ,
      kind: 'development',
      use: 'residential',
      name: 'Dev a consultar',
      active: true,
    }, context(accountA)) as { property_id: string };

    await executeCommand(db, 'property.upsert', unit('poa-unit', {
       ref_source: 'csv', ref_id: 'poa-unit' ,
      parent_id: dev.property_id,
      financials: { operations: [{ type: 'sale', price_on_request: true, currency: 'mxn' }] },
    }), context(accountA));

    const result = await executeQuery(db, 'property.get',
      { property_id: dev.property_id }, context(accountA)) as {
      rollup: { units_total: number; units_available: number; from_prices: unknown[] } | null;
    };
    expect(result.rollup).toEqual({ units_total: 1, units_available: 1, from_prices: [] });
  });

  it('a non-container and a childless container still read', async () => {
    const house = await executeCommand(db, 'property.upsert', {
       ref_source: 'csv', ref_id: 'house' ,
      kind: 'house',
      subtype: 'detached',
      name: 'Casa',
      active: true,
    }, context(accountA)) as { property_id: string };
    const building = await executeCommand(db, 'property.upsert', {
       ref_source: 'csv', ref_id: 'building' ,
      kind: 'building',
      name: 'Edificio',
      active: true,
    }, context(accountA)) as { property_id: string };

    const houseRead = await executeQuery(db, 'property.get',
      { property_id: house.property_id }, context(accountA)) as { rollup: unknown };
    expect(houseRead.rollup).toBeNull();

    const buildingRead = await executeQuery(db, 'property.get',
      { property_id: building.property_id }, context(accountA)) as { rollup: unknown };
    expect(buildingRead.rollup).toEqual({ units_total: 0, units_available: 0, from_prices: [] });
  });
});

describe('property.list rollup', () => {
  let db: Db;

  beforeEach(async () => {
    db = await freshDb();
  });

  it('a listed development carries its rollup, a listed unit has null', async () => {
    await seedDevelopment(db, accountA);
    const result = await executeQuery(db, 'property.list', {}, context(accountA)) as {
      items: Array<{
        name: string;
        rollup: {
          units_total: number; units_available: number;
          from_prices: Array<{ price: number; currency: string }>;
        } | null;
      }>;
    };

    const development = result.items.find((item) => item.name === 'Fraccionamiento');
    expect(development?.rollup).toEqual({
      units_total: 3,
      units_available: 2,
      from_prices: [{ type: 'sale', rental_period: null, price: 2_000_000, currency: 'MXN', price_basis: 'total' }],
    });
    const listedUnit = result.items.find((item) => item.name === 'unit-a');
    expect(listedUnit?.rollup).toBeNull();
  });
});

describe('property.search', () => {
  let db: Db;

  beforeEach(async () => {
    db = await freshDb();
    await executeCommand(db, 'property.upsert', unit('flat-2br'), context(accountA));
    await executeCommand(db, 'property.upsert', unit('house-3br', {
       ref_source: 'csv', ref_id: 'house-3br' ,
      kind: 'house',
      subtype: 'detached',
      financials: { operations: [{ type: 'sale', price: 5_000_000, currency: 'mxn' }] },
      specs: [{ scope: 'unit', key: 'bedrooms', value: 3 }],
    }), context(accountA));
    await executeCommand(db, 'property.upsert', unit('reserved-3br', {
      active: false,
      financials: { operations: [{ type: 'sale', price: 1_000_000, currency: 'mxn' }] },
      specs: [{ scope: 'unit', key: 'bedrooms', value: 3 }],
    }), context(accountA));
    await seedDevelopment(db, accountA);
  });

  it('finds available properties only, scoped to the account', async () => {
    await executeCommand(db, 'property.upsert', unit('other-account'), context(accountB));

    const result = await executeQuery(db, 'property.search', {}, context(accountA)) as {
      items: Array<{ id: string; name: string }>;
    };
    expect(result.items.map((item) => item.name).sort()).toEqual([
      'Fraccionamiento', 'flat-2br', 'house-3br', 'unit-a', 'unit-b',
    ]);
  });

  it('filters by bedrooms_min and price_max on the operation price', async () => {
    const big = await executeQuery(db, 'property.search',
      { bedrooms_min: 3 }, context(accountA)) as { items: Array<{ name: string }> };
    expect(big.items.map((item) => item.name)).toEqual(['house-3br']);

    const cheap = await executeQuery(db, 'property.search',
      { price_max: 3_000_000 }, context(accountA)) as {
      items: Array<{
        name: string;
        operations: Array<{ price: number }>;
        rollup: { from_prices: Array<{ price: number }> } | null;
      }>;
    };
    expect(cheap.items.map((item) => item.name).sort())
      .toEqual(['Fraccionamiento', 'flat-2br', 'unit-a', 'unit-b']);
    expect(cheap.items.every((item) =>
      (item.rollup?.from_prices[0]?.price ?? item.operations[0]?.price ?? 0) <= 3_000_000,
    )).toBe(true);
  });

  it('a container matches offer filters through its available children', async () => {
    const result = await executeQuery(db, 'property.search',
      { price_max: 3_000_000 }, context(accountA)) as {
      items: Array<{ name: string; rollup: unknown }>;
    };
    const dev = result.items.find((item) => item.name === 'Fraccionamiento');
    expect(dev).toBeDefined();
    expect(dev?.rollup).toEqual({
      units_total: 3,
      units_available: 2,
      from_prices: [{ type: 'sale', rental_period: null, price: 2_000_000, currency: 'MXN', price_basis: 'total' }],
    });
  });

  it('a price-filtered search skips an on-request-only property; an unfiltered one returns it', async () => {
    await executeCommand(db, 'property.upsert', unit('poa-flat', {
       ref_source: 'csv', ref_id: 'poa-flat' ,
      financials: { operations: [{ type: 'sale', price_on_request: true, currency: 'mxn' }] },
    }), context(accountA));

    const filtered = await executeQuery(db, 'property.search',
      { price_max: 5_000_000 }, context(accountA)) as { items: Array<{ name: string }> };
    expect(filtered.items.map((item) => item.name)).not.toContain('poa-flat');

    const unfiltered = await executeQuery(db, 'property.search', {}, context(accountA)) as {
      items: Array<{ name: string; operations: Array<Record<string, unknown>> }>;
    };
    const poa = unfiltered.items.find((item) => item.name === 'poa-flat');
    expect(poa?.operations).toEqual([{
      type: 'sale', type_label: 'venta', price: null, price_on_request: true,
      price_label: 'precio a consultar', currency: 'MXN', price_basis: 'total',
      rental_period: null, rental_period_label: null,
    }]);
  });

  it('a price-filtered search skips a container matched only through an on-request child', async () => {
    const dev = await executeCommand(db, 'property.upsert', {
       ref_source: 'csv', ref_id: 'dev-poa-search' ,
      kind: 'development',
      use: 'residential',
      name: 'Dev poa search',
      active: true,
    }, context(accountA)) as { property_id: string };
    await executeCommand(db, 'property.upsert', unit('poa-child', {
       ref_source: 'csv', ref_id: 'poa-child' ,
      parent_id: dev.property_id,
      financials: { operations: [{ type: 'sale', price_on_request: true, currency: 'mxn' }] },
    }), context(accountA));

    const filtered = await executeQuery(db, 'property.search',
      { price_max: 5_000_000 }, context(accountA)) as { items: Array<{ name: string }> };
    expect(filtered.items.map((item) => item.name)).not.toContain('Dev poa search');

    const unfiltered = await executeQuery(db, 'property.search', {}, context(accountA)) as {
      items: Array<{ name: string; rollup: { from_prices: unknown[] } | null }>;
    };
    const found = unfiltered.items.find((item) => item.name === 'Dev poa search');
    expect(found?.rollup).toEqual({ units_total: 1, units_available: 1, from_prices: [] });
  });

  it('never returns an inactive property, even with matching operations', async () => {
    const result = await executeQuery(db, 'property.search', {}, context(accountA)) as {
      items: Array<{ name: string }>;
    };
    expect(result.items.map((item) => item.name)).not.toContain('reserved-3br');
  });

  it('a search card carries a private address as null and a public one as the text', async () => {
    await executeCommand(db, 'property.upsert', unit('private', {
       ref_source: 'csv', ref_id: 'private' ,
      location: { address: 'Calle 5 #12, int. 3', address_private: true },
    }), context(accountA));
    await executeCommand(db, 'property.upsert', unit('public', {
       ref_source: 'csv', ref_id: 'public' ,
      location: { address: 'Colonia Roma, CDMX', address_private: false },
    }), context(accountA));

    const result = await executeQuery(db, 'property.search', {}, context(accountA)) as {
      items: Array<{ name: string; address: string | null }>;
    };
    const byName = new Map(result.items.map((item) => [item.name, item.address]));
    expect(byName.get('public')).toBe('Colonia Roma, CDMX');
    expect(byName.get('private')).toBeNull();
  });

  it('a search card carries the labels of the account vocabulary', async () => {
    const result = await executeQuery(db, 'property.search', {}, context(accountA)) as {
      items: Array<{ name: string; kind_label: string; subtype_label: string | null; use_label: string | null }>;
    };
    const flat = result.items.find((item) => item.name === 'flat-2br');
    expect(flat).toMatchObject({ kind_label: 'unidad', subtype_label: 'departamento', use_label: 'residencial' });
  });
});

describe('property.brief', () => {
  let db: Db;

  beforeEach(async () => {
    db = await freshDb();
  });

  it('a private-address brief carries no address and no coordinates anywhere', async () => {
    const id = await executeCommand(db, 'property.upsert', unit('brief-private', {
      location: { latitude: 19.43, longitude: -99.17, address: 'Av. Polanco 123', address_private: true },
    }), context(accountA)) as { property_id: string };

    const brief = await executeQuery(db, 'property.brief',
      { property_id: id.property_id }, context(accountA)) as { address: string | null };
    expect(brief.address).toBeNull();
    expect(JSON.stringify(brief)).not.toContain('19.43');
    expect(JSON.stringify(brief)).not.toContain('latitude');
    expect(JSON.stringify(brief)).not.toContain('longitude');
  });

  it('a private-address unit under a private-address parent serializes brief and card with no address, coordinates, metadata or external refs anywhere', async () => {
    const dev = await executeCommand(db, 'property.upsert', {
       ref_source: 'csv', ref_id: 'brief-dev-private' ,
      kind: 'development',
      use: 'residential',
      name: 'Fraccionamiento',
      active: true,
      metadata: { campaign: 'secret-brief' },
      location: { latitude: 19.42, longitude: -99.16, address: 'Roma Norte, CDMX', address_private: true },
    }, context(accountA)) as { property_id: string };
    const child = await executeCommand(db, 'property.upsert', unit('brief-child-private', {
      parent_id: dev.property_id,
      metadata: { campaign: 'secret-brief' },
      location: { latitude: 19.43, longitude: -99.17, address: 'Av. Polanco 123', address_private: true },
    }), context(accountA)) as { property_id: string };

    const brief = await executeQuery(db, 'property.brief',
      { property_id: child.property_id }, context(accountA)) as
      { address: string | null; rollup: unknown };
    expect(brief.address).toBeNull();
    const briefJson = JSON.stringify(brief);
    expect(briefJson).not.toContain('19.43');
    expect(briefJson).not.toContain('-99.17');
    expect(briefJson).not.toContain('latitude');
    expect(briefJson).not.toContain('longitude');
    expect(briefJson).not.toContain('metadata');
    expect(briefJson).not.toContain('secret-brief');
    expect(briefJson).not.toContain('external');
    expect(briefJson).not.toContain('ref_source');
    expect(briefJson).not.toContain('ref_id');
    expect(briefJson).not.toContain('Roma Norte');
    expect(briefJson).not.toContain('Polanco');

    const search = await executeQuery(db, 'property.search',
      {}, context(accountA)) as { items: Array<{ name: string; address: string | null }> };
    const card = search.items.find((item) => item.name === 'brief-child-private');
    expect(card).toBeDefined();
    expect(card?.address).toBeNull();
    const cardJson = JSON.stringify(card);
    expect(cardJson).not.toContain('19.43');
    expect(cardJson).not.toContain('-99.17');
    expect(cardJson).not.toContain('latitude');
    expect(cardJson).not.toContain('longitude');
    expect(cardJson).not.toContain('metadata');
    expect(cardJson).not.toContain('secret-brief');
    expect(cardJson).not.toContain('external');
    expect(cardJson).not.toContain('ref_source');
    expect(cardJson).not.toContain('ref_id');
    expect(cardJson).not.toContain('Roma Norte');
    expect(cardJson).not.toContain('Polanco');
  });

  it('an inactive property is not_found', async () => {
    const id = await executeCommand(db, 'property.upsert', unit('brief-closed', {
      active: false,
    }), context(accountA)) as { property_id: string };

    await expect(executeQuery(db, 'property.brief',
      { property_id: id.property_id }, context(accountA))).rejects.toMatchObject({ code: 'not_found' });
  });

  it('labels follow an account vocabulary override', async () => {
    await executeCommand(db, 'vocabulary.set', {
      locale: 'es-MX', key: 'kind.unit', label: 'Casa depto',
    }, context(accountA));
    const id = await executeCommand(db, 'property.upsert', unit('brief-override'), context(accountA)) as { property_id: string };

    const brief = await executeQuery(db, 'property.brief',
      { property_id: id.property_id }, context(accountA)) as { kind_label: string };
    expect(brief.kind_label).toBe('Casa depto');
  });

  it('a unit without its own address inherits the parent address and privacy', async () => {
    const dev = await executeCommand(db, 'property.upsert', {
       ref_source: 'csv', ref_id: 'brief-dev' ,
      kind: 'development',
      use: 'residential',
      name: 'Fraccionamiento',
      active: true,
      location: { address: 'Roma Norte, CDMX', address_private: true },
    }, context(accountA)) as { property_id: string };
    const child = await executeCommand(db, 'property.upsert', unit('brief-child', {
       ref_source: 'csv', ref_id: 'brief-child' ,
      parent_id: dev.property_id,
      location: {},
    }), context(accountA)) as { property_id: string };

    const brief = await executeQuery(db, 'property.brief',
      { property_id: child.property_id }, context(accountA)) as { address: string | null };
    expect(brief.address).toBeNull();

    await executeCommand(db, 'property.upsert', {
       ref_source: 'csv', ref_id: 'brief-dev' ,
      kind: 'development',
      use: 'residential',
      name: 'Fraccionamiento',
      active: true,
      location: { address: 'Roma Norte, CDMX', address_private: false },
    }, context(accountA));
    const publicChild = await executeCommand(db, 'property.upsert', unit('brief-child-2', {
       ref_source: 'csv', ref_id: 'brief-child-2' ,
      parent_id: dev.property_id,
      location: {},
    }), context(accountA)) as { property_id: string };
    const publicBrief = await executeQuery(db, 'property.brief',
      { property_id: publicChild.property_id }, context(accountA)) as { address: string | null };
    expect(publicBrief.address).toBe('Roma Norte, CDMX');
  });
});
