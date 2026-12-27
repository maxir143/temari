import { sql } from 'drizzle-orm';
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

describe('property.search name', () => {
  let db: Db;

  type NameSearchOut = {
    items: Array<{ name: string }>;
    name_match?: 'exact' | 'similar' | 'none';
  };

  beforeEach(async () => {
    db = await freshDb();
  });

  const home = (name: string, extra: Record<string, unknown> = {}) =>
    executeCommand(db, 'property.upsert', unit(name, extra), context(accountA));

  it('finds a name ignoring accents and case', async () => {
    await home('Casa Roblé');
    const result = await executeQuery(db, 'property.search',
      { name: 'casa roble' }, context(accountA)) as NameSearchOut;
    expect(result.name_match).toBe('exact');
    expect(result.items.map((item) => item.name)).toEqual(['Casa Roblé']);
  });

  it.each([
    ['Calle Uno 117, 4º Derecha', 'Calle Uno 117, 4.º Derecha'],
    ['Edificio Sur 3ºB', 'Edificio Sur 3.º B'],
    ['Edificio Sur 3ºB', 'Edificio Sur 3.ºB'],
    ['Piso 3º2', 'Piso 3.º 2.ª'],
    ['Torre Mar Piso (D)', 'Torre Mar Piso, D'],
    ['Torre Mar 1 - 5', 'Torre Mar 1 5'],
  ])('finds the home "%s" when the lead writes "%s"', async (name, search) => {
    await home(name);
    const result = await executeQuery(db, 'property.search',
      { name: search }, context(accountA)) as NameSearchOut;
    expect(result.name_match).toBe('exact');
    expect(result.items.map((item) => item.name)).toEqual([name]);
  });

  it('an amount does not find a home with the same digits', async () => {
    await home('Casa Azul 412');
    const result = await executeQuery(db, 'property.search',
      { name: '$2,412' }, context(accountA)) as NameSearchOut;
    expect(result.name_match).not.toBe('exact');
  });

  it('matches part of a longer name', async () => {
    await home('Residencial Casa Roble');
    const result = await executeQuery(db, 'property.search',
      { name: 'roble' }, context(accountA)) as NameSearchOut;
    expect(result.name_match).toBe('exact');
    expect(result.items.map((item) => item.name)).toEqual(['Residencial Casa Roble']);
  });

  it('finds a typo as a similar match', async () => {
    await home('Casa Roble');
    const result = await executeQuery(db, 'property.search',
      { name: 'Robel' }, context(accountA)) as NameSearchOut;
    expect(result.name_match).toBe('similar');
    expect(result.items.map((item) => item.name)).toEqual(['Casa Roble']);
  });

  it('an exact hit hides similar names', async () => {
    await home('Casa Roble');
    await home('Casa Rosa');
    const result = await executeQuery(db, 'property.search',
      { name: 'Casa Rosa' }, context(accountA)) as NameSearchOut;
    expect(result.name_match).toBe('exact');
    expect(result.items.map((item) => item.name)).toEqual(['Casa Rosa']);
  });

  it('a missing exact name returns a similar match, never exact', async () => {
    await home('Casa Roble');
    const result = await executeQuery(db, 'property.search',
      { name: 'Casa Rosa' }, context(accountA)) as NameSearchOut;
    expect(result.name_match).toBe('similar');
    expect(result.items.map((item) => item.name)).toEqual(['Casa Roble']);
  });

  it('nothing alike gives none and no items', async () => {
    await home('Casa Roble');
    const result = await executeQuery(db, 'property.search',
      { name: 'Xyzzy' }, context(accountA)) as NameSearchOut;
    expect(result.name_match).toBe('none');
    expect(result.items).toEqual([]);
  });

  it('a name below the similarity limit stays none', async () => {
    await home('Casa Roble');
    const result = await executeQuery(db, 'property.search',
      { name: 'Casa del Lago' }, context(accountA)) as NameSearchOut;
    expect(result.name_match).toBe('none');
    expect(result.items).toEqual([]);
  });

  it.each([
    ['Torre Marina Azul', 'Marinela'],
    ['Sevilla Pinar Girasol', 'Pinela'],
    ['Stone Golden Harbour', 'Harboela'],
  ])('a name sharing only the start of a word with "%s" stays none ("%s")', async (name, search) => {
    await home(name);
    const result = await executeQuery(db, 'property.search',
      { name: search }, context(accountA)) as NameSearchOut;
    expect(result.name_match).toBe('none');
    expect(result.items).toEqual([]);
  });

  it.each([
    ['Colinas Verdor', 'Verdro'],
    ['Silver Cedar Lofts', 'Cedra'],
  ])('a word with the same letters in another order finds "%s" as similar ("%s")', async (name, search) => {
    await home(name);
    const result = await executeQuery(db, 'property.search',
      { name: search }, context(accountA)) as NameSearchOut;
    expect(result.name_match).toBe('similar');
    expect(result.items.map((item) => item.name)).toEqual([name]);
  });

  it.each([
    ['Villa Los Pinos', 'Sol'],
    ['Roe Park Lofts', 'Ore'],
  ])('a word under 4 characters with the same letters as a word of "%s" stays none ("%s")', async (name, search) => {
    await home(name);
    const result = await executeQuery(db, 'property.search',
      { name: search }, context(accountA)) as NameSearchOut;
    expect(result.name_match).toBe('none');
    expect(result.items).toEqual([]);
  });

  it.each([
    ['Parque Via 18', 'Parque Vua'],
    ['Rivera Verde', 'Rivera Verdee'],
    ['Lomas Azul', 'Lomas Azules'],
    ['Greenwood Lofts', 'Greenwoods'],
  ])('a one-letter typo or plural of a whole word finds "%s" as similar ("%s")', async (name, search) => {
    await home(name);
    const result = await executeQuery(db, 'property.search',
      { name: search }, context(accountA)) as NameSearchOut;
    expect(result.name_match).toBe('similar');
    expect(result.items.map((item) => item.name)).toEqual([name]);
  });

  it('treats % as a plain character, never a wildcard', async () => {
    await home('Casa Roble');
    const result = await executeQuery(db, 'property.search',
      { name: '%' }, context(accountA)) as NameSearchOut;
    expect(result.name_match).toBe('none');
    expect(result.items).toEqual([]);
  });

  it('never returns inactive or other-account names', async () => {
    await home('Casa Roble');
    await home('Casa Roble Inactiva', { active: false });
    await executeCommand(db, 'property.upsert', unit('Casa Roble Ajena'), context(accountB));
    const result = await executeQuery(db, 'property.search',
      { name: 'Casa Roble' }, context(accountA)) as NameSearchOut;
    expect(result.name_match).toBe('exact');
    expect(result.items.map((item) => item.name)).toEqual(['Casa Roble']);
  });

  it('ANDs with operation', async () => {
    await home('Casa Roble Venta');
    await home('Casa Roble Renta', {
      financials: { operations: [{ type: 'rental', rental_period: 'month', price: 15_000, currency: 'mxn' }] },
    });
    const result = await executeQuery(db, 'property.search',
      { name: 'Casa Roble', operation: 'rental' }, context(accountA)) as NameSearchOut;
    expect(result.name_match).toBe('exact');
    expect(result.items.map((item) => item.name)).toEqual(['Casa Roble Renta']);
  });

  it('omits name_match when name is not sent', async () => {
    await home('Casa Roble');
    const result = await executeQuery(db, 'property.search', {}, context(accountA)) as Record<string, unknown>;
    expect(result).not.toHaveProperty('name_match');
  });

  it('all-none locations with name returns name_match none', async () => {
    await home('Casa Roble', { location: { address: 'Calle 1', neighborhood: 'Polanco' } });
    const result = await executeQuery(db, 'property.search',
      { name: 'Casa Roble', locations: ['Zzzzz'] }, context(accountA)) as NameSearchOut & {
      locations: Array<{ text: string; matched: string; names: string[]; suggestions: string[] }>;
    };
    expect(result.name_match).toBe('none');
    expect(result.items).toEqual([]);
    expect(result.locations).toEqual([
      { text: 'Zzzzz', matched: 'none', names: [], suggestions: [] },
    ]);
  });
});

describe('property.search locations', () => {
  let db: Db;

  type SearchOut = {
    items: Array<{ name: string; address: string | null }>;
    locations?: Array<{
      text: string;
      matched: 'zone' | 'state' | 'city' | 'neighborhood' | 'none';
      names: string[];
      suggestions: string[];
    }>;
  };

  const active = (name: string, location: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    executeCommand(db, 'property.upsert', unit(name, {
      location: { address: `Calle ${name}`, ...location },
      ...extra,
    }), context(accountA)) as Promise<{ property_id: string }>;

  beforeEach(async () => {
    db = await freshDb();
  });

  it('matches exact place names ignoring accents and case, and keeps a private address hidden', async () => {
    await active('coyoacan', {
      state: 'Ciudad de México', city: 'Ciudad de México', neighborhood: 'Coyoacán',
      address: 'Av. Coyoacán 123', address_private: true,
    });
    const result = await executeQuery(db, 'property.search',
      { locations: ['coyoacan'] }, context(accountA)) as SearchOut;
    expect(result.locations).toEqual([{
      text: 'coyoacan', matched: 'neighborhood',
      names: ['Coyoacán, Ciudad de México'], suggestions: [],
    }]);
    expect(result.items.map((item) => item.name)).toEqual(['coyoacan']);
    expect(result.items[0]?.address).toBeNull();

    const upper = await executeQuery(db, 'property.search',
      { locations: ['COYOACÁN'] }, context(accountA)) as SearchOut;
    expect(upper.locations?.[0]).toMatchObject({
      matched: 'neighborhood', names: ['Coyoacán, Ciudad de México'],
    });
  });

  it('a zone name or alias beats an exact place name and covers all members', async () => {
    await active('polanco-house', {
      state: 'Ciudad de México', city: 'Ciudad de México', neighborhood: 'Polanco',
    });
    await active('roma-house', {
      state: 'Ciudad de México', city: 'Ciudad de México', neighborhood: 'Roma Norte',
    });
    await executeCommand(db, 'zone.upsert', {
      name: 'Polanco', aliases: ['polanquito'],
      members: [{ city: 'Ciudad de México' }],
    }, context(accountA));

    const result = await executeQuery(db, 'property.search',
      { locations: ['Polanco'] }, context(accountA)) as SearchOut;
    expect(result.locations).toEqual([{
      text: 'Polanco', matched: 'zone', names: ['Polanco'], suggestions: [],
    }]);
    expect(result.items.map((item) => item.name).sort())
      .toEqual(['polanco-house', 'roma-house']);

    const alias = await executeQuery(db, 'property.search',
      { locations: ['polanquito'] }, context(accountA)) as SearchOut;
    expect(alias.locations?.[0]).toMatchObject({
      matched: 'zone', names: ['Polanco'],
    });
  });

  it('a member with two keys requires both, and a group matches any member', async () => {
    await active('gdl-centro', {
      state: 'Jalisco', city: 'Guadalajara', neighborhood: 'Centro',
    });
    await active('gdl-zapopan', {
      state: 'Jalisco', city: 'Zapopan', neighborhood: 'Centro',
    });
    await executeCommand(db, 'zone.upsert', {
      name: 'GDL Centro',
      members: [{ state: 'Jalisco', city: 'Guadalajara', neighborhood: 'Centro' }],
    }, context(accountA));
    await executeCommand(db, 'zone.upsert', {
      name: 'Zona Grupo',
      members: [{ city: 'Guadalajara' }, { neighborhood: 'Centro' }],
    }, context(accountA));

    const strict = await executeQuery(db, 'property.search',
      { locations: ['GDL Centro'] }, context(accountA)) as SearchOut;
    expect(strict.locations?.[0]).toMatchObject({ matched: 'zone', names: ['GDL Centro'] });
    expect(strict.items.map((item) => item.name)).toEqual(['gdl-centro']);

    const group = await executeQuery(db, 'property.search',
      { locations: ['Zona Grupo'] }, context(accountA)) as SearchOut;
    expect(group.locations?.[0]).toMatchObject({ matched: 'zone', names: ['Zona Grupo'] });
    expect(group.items.map((item) => item.name).sort())
      .toEqual(['gdl-centro', 'gdl-zapopan']);
  });

  it('returns both labels for a neighborhood in two cities, then narrows by its label', async () => {
    await active('q-centro', {
      state: 'Querétaro', city: 'Querétaro', neighborhood: 'Centro',
    });
    await active('c-centro', {
      state: 'Ciudad de México', city: 'Ciudad de México', neighborhood: 'Centro',
    });

    const both = await executeQuery(db, 'property.search',
      { locations: ['Centro'] }, context(accountA)) as SearchOut;
    expect(both.locations?.[0]).toMatchObject({
      matched: 'neighborhood',
      names: ['Centro, Ciudad de México', 'Centro, Querétaro'],
    });
    expect(both.items.map((item) => item.name).sort()).toEqual(['c-centro', 'q-centro']);

    const label = await executeQuery(db, 'property.search',
      { locations: ['Centro, Querétaro'] }, context(accountA)) as SearchOut;
    expect(label.locations?.[0]).toEqual({
      text: 'Centro, Querétaro', matched: 'neighborhood',
      names: ['Centro, Querétaro'], suggestions: [],
    });
    expect(label.items.map((item) => item.name)).toEqual(['q-centro']);

    const cityLabel = await executeQuery(db, 'property.search',
      { locations: ['Querétaro, Querétaro'] }, context(accountA)) as SearchOut;
    expect(cityLabel.locations?.[0]).toMatchObject({
      matched: 'city', names: ['Querétaro, Querétaro'],
    });
    expect(cityLabel.items.map((item) => item.name)).toEqual(['q-centro']);
  });

  it('resolves a typo by pg_trgm similarity when one candidate is best', async () => {
    await active('polanco-typo', {
      state: 'Ciudad de México', city: 'Ciudad de México', neighborhood: 'Polanco',
    });
    const result = await executeQuery(db, 'property.search',
      { locations: ['Polancoo'] }, context(accountA)) as SearchOut;
    expect(result.locations?.[0]).toMatchObject({
      matched: 'neighborhood', names: ['Polanco, Ciudad de México'],
    });
    expect(result.items.map((item) => item.name)).toEqual(['polanco-typo']);
  });

  it('resolves a typo of a name shared by city and state to the city', async () => {
    await active('cdmx-typo', {
      state: 'Ciudad de México', city: 'Ciudad de México', neighborhood: 'Roma Norte',
    });
    const result = await executeQuery(db, 'property.search',
      { locations: ['Ciudad de Mexco'] }, context(accountA)) as SearchOut;
    expect(result.locations?.[0]).toEqual({
      text: 'Ciudad de Mexco',
      matched: 'city',
      names: ['Ciudad de México, Ciudad de México'],
      suggestions: [],
    });
    expect(result.items.map((item) => item.name)).toEqual(['cdmx-typo']);
  });

  it('never suggests a zone without an active property, but an exact hit still matches it', async () => {
    await active('polanco-solo', {
      state: 'Ciudad de México', city: 'Ciudad de México', neighborhood: 'Polanco',
    });
    await executeCommand(db, 'zone.upsert', {
      name: 'Coyoacán', members: [{ state: 'Nayarit' }],
    }, context(accountA));

    const exact = await executeQuery(db, 'property.search',
      { locations: ['Coyoacán'] }, context(accountA)) as SearchOut;
    expect(exact.locations).toEqual([{
      text: 'Coyoacán', matched: 'zone', names: ['Coyoacán'], suggestions: [],
    }]);
    expect(exact.items).toEqual([]);

    const partial = await executeQuery(db, 'property.search',
      { locations: ['Coyoa'] }, context(accountA)) as SearchOut;
    expect(partial.locations?.[0]?.matched).toBe('none');
    expect(partial.locations?.[0]?.suggestions).not.toContain('Coyoacán');
    expect(partial.items).toEqual([]);
  });

  it('returns none with suggestions, and mixed found and none keeps only matched homes', async () => {
    await active('polanco-only', { neighborhood: 'Polanco' });
    const none = await executeQuery(db, 'property.search',
      { locations: ['Pol'] }, context(accountA)) as SearchOut;
    expect(none.locations).toEqual([{
      text: 'Pol', matched: 'none', names: [], suggestions: ['Polanco'],
    }]);
    expect(none.items).toEqual([]);

    const mixed = await executeQuery(db, 'property.search',
      { locations: ['Polanco', 'Zzzzz'] }, context(accountA)) as SearchOut;
    expect(mixed.locations).toHaveLength(2);
    expect(mixed.locations?.[0]).toMatchObject({ text: 'Polanco', matched: 'neighborhood' });
    expect(mixed.locations?.[1]).toMatchObject({ text: 'Zzzzz', matched: 'none', names: [] });
    expect(mixed.items.map((item) => item.name)).toEqual(['polanco-only']);

    const allNone = await executeQuery(db, 'property.search',
      { locations: ['Zzzzz', 'Qqqqq'] }, context(accountA)) as SearchOut;
    expect(allNone.items).toEqual([]);
    expect(allNone.locations?.map((entry) => entry.matched)).toEqual(['none', 'none']);

    const absent = await executeQuery(db, 'property.search', {}, context(accountA)) as SearchOut;
    expect(absent).not.toHaveProperty('locations');
  });

  it('matches an inherited place on a unit and never suggests an inactive place', async () => {
    const building = await executeCommand(db, 'property.upsert', {
      ref_source: 'api', ref_id: 'bld-places',
      kind: 'building', name: 'Torre Providencia', active: true,
      location: { state: 'Jalisco', city: 'Guadalajara', neighborhood: 'Providencia' },
    }, context(accountA)) as { property_id: string };
    await executeCommand(db, 'property.upsert', {
      ref_source: 'api', ref_id: 'unit-places',
      kind: 'unit', subtype: 'apartment', name: 'Depto 1',
      parent_id: building.property_id, active: true,
    }, context(accountA));
    await active('inactivo', {
      state: 'Jalisco', city: 'Guadalajara', neighborhood: 'Coyoacán',
    }, { active: false });

    const inherited = await executeQuery(db, 'property.search',
      { locations: ['Providencia'] }, context(accountA)) as SearchOut;
    expect(inherited.locations?.[0]).toEqual({
      text: 'Providencia', matched: 'neighborhood',
      names: ['Providencia, Guadalajara'], suggestions: [],
    });
    expect(inherited.items.map((item) => item.name).sort())
      .toEqual(['Depto 1', 'Torre Providencia']);

    const inactive = await executeQuery(db, 'property.search',
      { locations: ['Coyoacán'] }, context(accountA)) as SearchOut;
    expect(inactive.locations?.[0]).toMatchObject({
      matched: 'none', names: [],
    });
    expect(inactive.locations?.[0]?.suggestions.join(' ')).not.toContain('Coyoacán');
    expect(inactive.items).toEqual([]);
  });

  it('returns none with no suggestions when there are no active places or zones', async () => {
    const result = await executeQuery(db, 'property.search',
      { locations: ['Polanco'] }, context(accountA)) as SearchOut;
    expect(result.locations).toEqual([{
      text: 'Polanco', matched: 'none', names: [], suggestions: [],
    }]);
    expect(result.items).toEqual([]);
  });

  it('returns none with no suggestions when a zone matches no active place', async () => {
    await executeCommand(db, 'zone.upsert', {
      name: 'Polanco', members: [{ state: 'Nayarit' }],
    }, context(accountA));
    const result = await executeQuery(db, 'property.search',
      { locations: ['Zzzzz'] }, context(accountA)) as SearchOut;
    expect(result.locations).toEqual([{
      text: 'Zzzzz', matched: 'none', names: [], suggestions: [],
    }]);
    expect(result.items).toEqual([]);
  });

  it('Polanco finds homes in every Polanco section and lists all three labels', async () => {
    const place = { state: 'Ciudad de México', city: 'Ciudad de México' };
    await active('polanco-v', { ...place, neighborhood: 'Polanco V Sección' });
    await active('polanco-iv', { ...place, neighborhood: 'Polanco IV Sección' });
    await active('polanco-reforma', { ...place, neighborhood: 'Polanco Reforma' });
    const names = [
      'Polanco IV Sección, Ciudad de México',
      'Polanco Reforma, Ciudad de México',
      'Polanco V Sección, Ciudad de México',
    ];

    for (const text of ['Polanco', 'todo Polanco']) {
      const result = await executeQuery(db, 'property.search',
        { locations: [text] }, context(accountA)) as SearchOut;
      expect(result.locations).toEqual([{
        text, matched: 'neighborhood', names, suggestions: [],
      }]);
      expect(result.items.map((item) => item.name).sort())
        .toEqual(['polanco-iv', 'polanco-reforma', 'polanco-v']);
    }
  });

  it('Polanco also covers a home stored as plain Polanco and the other sections of its city', async () => {
    const place = { state: 'Ciudad de México', city: 'Ciudad de México' };
    await active('polanco-plain', { ...place, neighborhood: 'Polanco' });
    await active('polanco-v', { ...place, neighborhood: 'Polanco V Sección' });
    await active('polanco-iv', { ...place, neighborhood: 'Polanco IV Sección' });
    await active('polanco-reforma', { ...place, neighborhood: 'Polanco Reforma' });
    const names = [
      'Polanco IV Sección, Ciudad de México',
      'Polanco Reforma, Ciudad de México',
      'Polanco V Sección, Ciudad de México',
      'Polanco, Ciudad de México',
    ];

    for (const text of ['Polanco', 'todo Polanco']) {
      const result = await executeQuery(db, 'property.search',
        { locations: [text] }, context(accountA)) as SearchOut;
      expect(result.locations).toEqual([{
        text, matched: 'neighborhood', names, suggestions: [],
      }]);
      expect(result.items.map((item) => item.name).sort())
        .toEqual(['polanco-iv', 'polanco-plain', 'polanco-reforma', 'polanco-v']);
    }
  });

  it('Polanco V texts find only section V', async () => {
    const place = { state: 'Ciudad de México', city: 'Ciudad de México' };
    await active('polanco-v', { ...place, neighborhood: 'Polanco V Sección' });
    await active('polanco-iv', { ...place, neighborhood: 'Polanco IV Sección' });
    await active('polanco-reforma', { ...place, neighborhood: 'Polanco Reforma' });

    for (const text of ['Polanco V', 'polanco sección 5', 'quinta sección de Polanco']) {
      const result = await executeQuery(db, 'property.search',
        { locations: [text] }, context(accountA)) as SearchOut;
      expect(result.locations).toEqual([{
        text, matched: 'neighborhood',
        names: ['Polanco V Sección, Ciudad de México'], suggestions: [],
      }]);
      expect(result.items.map((item) => item.name)).toEqual(['polanco-v']);
    }
  });

  it('Polanco V texts with a zone Polanco still find only section V', async () => {
    const place = { state: 'Ciudad de México', city: 'Ciudad de México' };
    await active('polanco-v', { ...place, neighborhood: 'Polanco V Sección' });
    await active('polanco-iv', { ...place, neighborhood: 'Polanco IV Sección' });
    await active('polanco-reforma', { ...place, neighborhood: 'Polanco Reforma' });
    await executeCommand(db, 'zone.upsert', {
      name: 'Polanco', members: [{ state: 'Ciudad de México', city: 'Ciudad de México' }],
    }, context(accountA));

    for (const text of ['Polanco V', 'polanco sección 5', 'quinta sección de Polanco']) {
      const result = await executeQuery(db, 'property.search',
        { locations: [text] }, context(accountA)) as SearchOut;
      expect(result.locations).toEqual([{
        text, matched: 'neighborhood',
        names: ['Polanco V Sección, Ciudad de México'], suggestions: [],
      }]);
      expect(result.items.map((item) => item.name)).toEqual(['polanco-v']);
    }
  });

  it('Polanco V when only section IV exists returns none and suggests IV', async () => {
    await active('polanco-iv', {
      state: 'Ciudad de México', city: 'Ciudad de México', neighborhood: 'Polanco IV Sección',
    });
    const result = await executeQuery(db, 'property.search',
      { locations: ['Polanco V'] }, context(accountA)) as SearchOut;
    expect(result.locations?.[0]).toMatchObject({ text: 'Polanco V', matched: 'none', names: [] });
    expect(result.locations?.[0]?.suggestions)
      .toContain('Polanco IV Sección, Ciudad de México');
    expect(result.items).toEqual([]);
  });

  it('Polanco V with a zone Polanco returns none and still suggests IV', async () => {
    await active('polanco-iv', {
      state: 'Ciudad de México', city: 'Ciudad de México', neighborhood: 'Polanco IV Sección',
    });
    await executeCommand(db, 'zone.upsert', {
      name: 'Polanco', members: [{ state: 'Ciudad de México', city: 'Ciudad de México' }],
    }, context(accountA));
    const result = await executeQuery(db, 'property.search',
      { locations: ['Polanco V'] }, context(accountA)) as SearchOut;
    expect(result.locations?.[0]).toMatchObject({ text: 'Polanco V', matched: 'none', names: [] });
    expect(result.locations?.[0]?.suggestions)
      .toContain('Polanco IV Sección, Ciudad de México');
    expect(result.items).toEqual([]);
  });

  it('CDMX and D.F. find homes stored with city Ciudad de México or only state Ciudad de México', async () => {
    await active('miguel-hidalgo-home', {
      state: 'Ciudad de México', city: 'Miguel Hidalgo', neighborhood: 'Polanco',
    });
    await active('ciudad-cdmx-home', {
      state: 'Ciudad de México', city: 'Ciudad de México', neighborhood: 'Roma Norte',
    });

    for (const text of ['CDMX', 'D.F.']) {
      const result = await executeQuery(db, 'property.search',
        { locations: [text] }, context(accountA)) as SearchOut;
      expect(result.locations).toEqual([{
        text, matched: 'state', names: ['Ciudad de México'], suggestions: [],
      }]);
      expect(result.items.map((item) => item.name).sort())
        .toEqual(['ciudad-cdmx-home', 'miguel-hidalgo-home']);
    }
  });

  it('resolves a place name followed by its city or state, and a parent before it', async () => {
    await active('recoletos-home', {
      state: 'Comunidad de Madrid', city: 'Madrid', neighborhood: 'Recoletos',
    });
    await active('polanco-cdmx-home', {
      state: 'Ciudad de México', city: 'Ciudad de México', neighborhood: 'Polanco',
    });
    await active('madrid-centro-home', {
      state: 'Comunidad de Madrid', city: 'Madrid', neighborhood: 'Centro',
    });
    await active('queretaro-centro-home', {
      state: 'Querétaro', city: 'Querétaro', neighborhood: 'Centro',
    });

    const recoletos = await executeQuery(db, 'property.search',
      { locations: ['Recoletos Madrid'] }, context(accountA)) as SearchOut;
    expect(recoletos.locations?.[0]).toEqual({
      text: 'Recoletos Madrid', matched: 'neighborhood',
      names: ['Recoletos, Madrid'], suggestions: [],
    });
    expect(recoletos.items.map((item) => item.name)).toEqual(['recoletos-home']);

    const polanco = await executeQuery(db, 'property.search',
      { locations: ['Polanco CDMX'] }, context(accountA)) as SearchOut;
    expect(polanco.locations?.[0]).toEqual({
      text: 'Polanco CDMX', matched: 'neighborhood',
      names: ['Polanco, Ciudad de México'], suggestions: [],
    });
    expect(polanco.items.map((item) => item.name)).toEqual(['polanco-cdmx-home']);

    const madridCentro = await executeQuery(db, 'property.search',
      { locations: ['Madrid Centro'] }, context(accountA)) as SearchOut;
    expect(madridCentro.locations?.[0]).toEqual({
      text: 'Madrid Centro', matched: 'neighborhood',
      names: ['Centro, Madrid'], suggestions: [],
    });
    expect(madridCentro.items.map((item) => item.name)).toEqual(['madrid-centro-home']);
  });

  it('Polanco CDMX expands to the same-city Polanco sections, while Polanco V CDMX stays on V', async () => {
    await active('polanco-plain', {
      state: 'Ciudad de México', city: 'Ciudad de México', neighborhood: 'Polanco',
    });
    await active('polanco-v', {
      state: 'Ciudad de México', city: 'Ciudad de México', neighborhood: 'Polanco V Sección',
    });

    const all = await executeQuery(db, 'property.search',
      { locations: ['Polanco CDMX'] }, context(accountA)) as SearchOut;
    expect(all.locations?.[0]).toEqual({
      text: 'Polanco CDMX', matched: 'neighborhood',
      names: ['Polanco V Sección, Ciudad de México', 'Polanco, Ciudad de México'],
      suggestions: [],
    });
    expect(all.items.map((item) => item.name).sort()).toEqual(['polanco-plain', 'polanco-v']);

    const section = await executeQuery(db, 'property.search',
      { locations: ['Polanco V CDMX'] }, context(accountA)) as SearchOut;
    expect(section.locations?.[0]).toEqual({
      text: 'Polanco V CDMX', matched: 'neighborhood',
      names: ['Polanco V Sección, Ciudad de México'], suggestions: [],
    });
    expect(section.items.map((item) => item.name)).toEqual(['polanco-v']);
  });

  it('does not resolve Centro Guadalajara when Centro only exists in Querétaro', async () => {
    await active('queretaro-centro-home', {
      state: 'Querétaro', city: 'Querétaro', neighborhood: 'Centro',
    });
    const result = await executeQuery(db, 'property.search',
      { locations: ['Centro Guadalajara'] }, context(accountA)) as SearchOut;
    expect(result.locations?.[0]).toMatchObject({ matched: 'none', names: [] });
    expect(result.items).toEqual([]);
  });

  it('suggests but does not match a place word found inside a wider state or city name', async () => {
    await active('nuevo-leon-home', {
      state: 'Nuevo León', city: 'Monterrey', neighborhood: 'Centro',
    });
    await active('miguel-hidalgo-home', {
      state: 'Ciudad de México', city: 'Miguel Hidalgo', neighborhood: 'Lomas',
    });

    const leon = await executeQuery(db, 'property.search',
      { locations: ['León'] }, context(accountA)) as SearchOut;
    expect(leon.locations?.[0]).toMatchObject({ matched: 'none', names: [] });
    expect(leon.locations?.[0]?.suggestions).toContain('Nuevo León');
    expect(leon.items).toEqual([]);

    const hidalgo = await executeQuery(db, 'property.search',
      { locations: ['Hidalgo'] }, context(accountA)) as SearchOut;
    expect(hidalgo.locations?.[0]).toMatchObject({ matched: 'none', names: [] });
    expect(hidalgo.locations?.[0]?.suggestions)
      .toContain('Miguel Hidalgo, Ciudad de México');
    expect(hidalgo.items).toEqual([]);
  });

  it('Madrid Río does not match Río Rosas in Madrid', async () => {
    await active('rio-rosas-home', {
      state: 'Comunidad de Madrid', city: 'Madrid', neighborhood: 'Río Rosas',
    });
    const result = await executeQuery(db, 'property.search',
      { locations: ['Madrid Río'] }, context(accountA)) as SearchOut;
    expect(result.locations?.[0]).toMatchObject({ matched: 'none', names: [] });
    expect(result.items).toEqual([]);
  });

  it('colonia Del Valle does not match Valle de Bravo', async () => {
    await active('valle-de-bravo-home', {
      state: 'Estado de México', city: 'Valle de Bravo', neighborhood: 'Valle de Bravo',
    });
    const result = await executeQuery(db, 'property.search',
      { locations: ['colonia Del Valle'] }, context(accountA)) as SearchOut;
    expect(result.locations?.[0]).toMatchObject({ matched: 'none', names: [] });
    expect(result.items).toEqual([]);
  });

  it('toda la CDMX finds homes stored with city Ciudad de México or only state Ciudad de México', async () => {
    await active('miguel-hidalgo-home', {
      state: 'Ciudad de México', city: 'Miguel Hidalgo', neighborhood: 'Polanco',
    });
    await active('ciudad-cdmx-home', {
      state: 'Ciudad de México', city: 'Ciudad de México', neighborhood: 'Roma Norte',
    });

    const result = await executeQuery(db, 'property.search',
      { locations: ['toda la CDMX'] }, context(accountA)) as SearchOut;
    expect(result.locations).toEqual([{
      text: 'toda la CDMX', matched: 'state', names: ['Ciudad de México'], suggestions: [],
    }]);
    expect(result.items.map((item) => item.name).sort())
      .toEqual(['ciudad-cdmx-home', 'miguel-hidalgo-home']);
  });

  it('la Roma finds Roma Norte', async () => {
    await active('roma-norte-home', {
      state: 'Ciudad de México', city: 'Ciudad de México', neighborhood: 'Roma Norte',
    });

    const result = await executeQuery(db, 'property.search',
      { locations: ['la Roma'] }, context(accountA)) as SearchOut;
    expect(result.locations?.[0]).toEqual({
      text: 'la Roma', matched: 'neighborhood',
      names: ['Roma Norte, Ciudad de México'], suggestions: [],
    });
    expect(result.items.map((item) => item.name)).toEqual(['roma-norte-home']);
  });

  it('zona de Polanco resolves to Polanco', async () => {
    await active('polanco-home', {
      state: 'Ciudad de México', city: 'Ciudad de México', neighborhood: 'Polanco',
    });

    const result = await executeQuery(db, 'property.search',
      { locations: ['zona de Polanco'] }, context(accountA)) as SearchOut;
    expect(result.locations?.[0]).toEqual({
      text: 'zona de Polanco', matched: 'neighborhood',
      names: ['Polanco, Ciudad de México'], suggestions: [],
    });
    expect(result.items.map((item) => item.name)).toEqual(['polanco-home']);
  });

  it('barrio de la Latina resolves to a stored La Latina', async () => {
    await active('latina-home', {
      state: 'Ciudad de México', city: 'Ciudad de México', neighborhood: 'La Latina',
    });

    const result = await executeQuery(db, 'property.search',
      { locations: ['barrio de la Latina'] }, context(accountA)) as SearchOut;
    expect(result.locations?.[0]).toEqual({
      text: 'barrio de la Latina', matched: 'neighborhood',
      names: ['La Latina, Ciudad de México'], suggestions: [],
    });
    expect(result.items.map((item) => item.name)).toEqual(['latina-home']);
  });

  it('barrio de la Latina resolves to a stored Latina', async () => {
    await active('latina-home', {
      state: 'Ciudad de México', city: 'Ciudad de México', neighborhood: 'Latina',
    });

    const result = await executeQuery(db, 'property.search',
      { locations: ['barrio de la Latina'] }, context(accountA)) as SearchOut;
    expect(result.locations?.[0]).toEqual({
      text: 'barrio de la Latina', matched: 'neighborhood',
      names: ['Latina, Ciudad de México'], suggestions: [],
    });
    expect(result.items.map((item) => item.name)).toEqual(['latina-home']);
  });

  it('Zona Rosa does not match a Rosa Castilla neighborhood', async () => {
    await active('rosa-castilla-home', {
      state: 'Ciudad de México', city: 'Ciudad de México', neighborhood: 'Rosa Castilla',
    });

    const result = await executeQuery(db, 'property.search',
      { locations: ['Zona Rosa'] }, context(accountA)) as SearchOut;
    expect(result.locations?.[0]).toMatchObject({ matched: 'none', names: [] });
    expect(result.items).toEqual([]);
  });

  it('zona <name> matches the name, and a real neighborhood named Zona <word> wins', async () => {
    await active('valle-home', {
      state: 'Estado Ficticio', city: 'Ciudad Imaginaria', neighborhood: 'Valle Alto',
    });
    await active('zona-verde-home', {
      state: 'Estado Ficticio', city: 'Ciudad Imaginaria', neighborhood: 'Zona Verde',
    });
    await active('verde-home', {
      state: 'Estado Ficticio', city: 'Ciudad Imaginaria', neighborhood: 'Verde',
    });

    const zona = await executeQuery(db, 'property.search',
      { locations: ['zona Valle Alto'] }, context(accountA)) as SearchOut;
    expect(zona.locations?.[0]).toEqual({
      text: 'zona Valle Alto', matched: 'neighborhood',
      names: ['Valle Alto, Ciudad Imaginaria'], suggestions: [],
    });
    expect(zona.items.map((item) => item.name)).toEqual(['valle-home']);

    const real = await executeQuery(db, 'property.search',
      { locations: ['Zona Verde'] }, context(accountA)) as SearchOut;
    expect(real.locations?.[0]).toMatchObject({
      matched: 'neighborhood', names: ['Zona Verde, Ciudad Imaginaria'],
    });
    expect(real.items.map((item) => item.name)).toEqual(['zona-verde-home']);
  });

  it('English <name> area, with a leading the, matches the name', async () => {
    await active('valle-english', {
      state: 'Estado Ficticio', city: 'Ciudad Imaginaria', neighborhood: 'Valle Alto',
    });
    const area = await executeQuery(db, 'property.search',
      { locations: ['the Valle Alto area'] }, context(accountA)) as SearchOut;
    expect(area.locations?.[0]).toEqual({
      text: 'the Valle Alto area', matched: 'neighborhood',
      names: ['Valle Alto, Ciudad Imaginaria'], suggestions: [],
    });
    expect(area.items.map((item) => item.name)).toEqual(['valle-english']);

    const neighbourhood = await executeQuery(db, 'property.search',
      { locations: ['Valle Alto neighbourhood'] }, context(accountA)) as SearchOut;
    expect(neighbourhood.locations?.[0]).toMatchObject({
      matched: 'neighborhood', names: ['Valle Alto, Ciudad Imaginaria'],
    });
  });

  it('English <A> area does not match one longer neighborhood or a similar name', async () => {
    await active('robles-altos-english', {
      state: 'Estado Ficticio', city: 'Ciudad Imaginaria', neighborhood: 'Robles Altos',
    });
    const longer = await executeQuery(db, 'property.search',
      { locations: ['Robles area'] }, context(accountA)) as SearchOut;
    expect(longer.locations?.[0]).toMatchObject({ matched: 'none', names: [] });
    expect(longer.items).toEqual([]);

    const similar = await executeQuery(db, 'property.search',
      { locations: ['Valle Alt area'] }, context(accountA)) as SearchOut;
    expect(similar.locations?.[0]).toMatchObject({ matched: 'none', names: [] });
  });

  it('English <A> area matches <A> II when that is the only extra word', async () => {
    await active('robles-ii-english', {
      state: 'Estado Ficticio', city: 'Ciudad Imaginaria', neighborhood: 'Robles II',
    });
    const section = await executeQuery(db, 'property.search',
      { locations: ['Robles area'] }, context(accountA)) as SearchOut;
    expect(section.locations?.[0]).toMatchObject({
      matched: 'neighborhood', names: ['Robles II, Ciudad Imaginaria'],
    });
    expect(section.items.map((item) => item.name)).toEqual(['robles-ii-english']);
  });

  it('zona <unknown> stays none with suggestions', async () => {
    await active('valle-typo', {
      state: 'Estado Ficticio', city: 'Ciudad Imaginaria', neighborhood: 'Valle Alto',
    });
    const result = await executeQuery(db, 'property.search',
      { locations: ['Zona Valle Alt'] }, context(accountA)) as SearchOut;
    expect(result.locations?.[0]).toMatchObject({
      matched: 'none', names: [], suggestions: ['Valle Alto, Ciudad Imaginaria'],
    });
    expect(result.items).toEqual([]);
  });

  it('zona <A> does not match one longer neighborhood', async () => {
    await active('robles-altos', {
      state: 'Estado Ficticio', city: 'Ciudad Imaginaria', neighborhood: 'Robles Altos',
    });
    const longer = await executeQuery(db, 'property.search',
      { locations: ['Zona Robles'] }, context(accountA)) as SearchOut;
    expect(longer.locations?.[0]).toMatchObject({ matched: 'none', names: [] });
    expect(longer.items).toEqual([]);
  });

  it('zona <A> matches <A> II when that is the only extra word', async () => {
    await active('robles-ii', {
      state: 'Estado Ficticio', city: 'Ciudad Imaginaria', neighborhood: 'Robles II',
    });
    const section = await executeQuery(db, 'property.search',
      { locations: ['Zona Robles'] }, context(accountA)) as SearchOut;
    expect(section.locations?.[0]).toMatchObject({
      matched: 'neighborhood', names: ['Robles II, Ciudad Imaginaria'],
    });
    expect(section.items.map((item) => item.name)).toEqual(['robles-ii']);
  });

  it('zona <A> matches every neighborhood named <A> <other word> when there are several', async () => {
    await active('robles-norte', {
      state: 'Estado Ficticio', city: 'Ciudad Imaginaria', neighborhood: 'Robles Norte',
    });
    await active('robles-sur', {
      state: 'Estado Ficticio', city: 'Ciudad Imaginaria', neighborhood: 'Robles Sur',
    });
    const several = await executeQuery(db, 'property.search',
      { locations: ['Zona Robles'] }, context(accountA)) as SearchOut;
    expect(several.locations?.[0]).toMatchObject({
      matched: 'neighborhood',
      names: ['Robles Norte, Ciudad Imaginaria', 'Robles Sur, Ciudad Imaginaria'],
    });
    expect(several.items.map((item) => item.name).sort()).toEqual(['robles-norte', 'robles-sur']);
  });

  it('zona <A>, <city> matches <A> II and <A> III, and stays none for one longer name', async () => {
    await active('pedregal-ii', {
      state: 'Estado Ficticio', city: 'Ciudad Imaginaria', neighborhood: 'Pedregal II',
    });
    await active('pedregal-iii', {
      state: 'Estado Ficticio', city: 'Ciudad Imaginaria', neighborhood: 'Pedregal III',
    });
    const sections = await executeQuery(db, 'property.search',
      { locations: ['Zona Pedregal, Ciudad Imaginaria'] }, context(accountA)) as SearchOut;
    expect(sections.locations?.[0]).toMatchObject({
      matched: 'neighborhood',
      names: ['Pedregal II, Ciudad Imaginaria', 'Pedregal III, Ciudad Imaginaria'],
    });
    expect(sections.items.map((item) => item.name).sort()).toEqual(['pedregal-ii', 'pedregal-iii']);

    await active('pinar-altos', {
      state: 'Estado Ficticio', city: 'Ciudad Imaginaria', neighborhood: 'Pinar Altos',
    });
    const longer = await executeQuery(db, 'property.search',
      { locations: ['Zona Pinar, Ciudad Imaginaria'] }, context(accountA)) as SearchOut;
    expect(longer.locations?.[0]).toMatchObject({ matched: 'none', names: [] });
    expect(longer.items).toEqual([]);
  });

  it('zona <A>, cdmx matches every <A> <direction> in a Ciudad de Mexico borough', async () => {
    await active('lomas-norte', {
      state: 'Ciudad de México', city: 'Alcaldía Ficticia', neighborhood: 'Lomas Norte',
    });
    await active('lomas-sur', {
      state: 'Ciudad de México', city: 'Alcaldía Ficticia', neighborhood: 'Lomas Sur',
    });
    const borough = await executeQuery(db, 'property.search',
      { locations: ['Zona Lomas, cdmx'] }, context(accountA)) as SearchOut;
    expect(borough.locations?.[0]).toMatchObject({
      matched: 'neighborhood',
      names: ['Lomas Norte, Alcaldía Ficticia', 'Lomas Sur, Alcaldía Ficticia'],
    });
    expect(borough.items.map((item) => item.name).sort()).toEqual(['lomas-norte', 'lomas-sur']);
  });

  it('A/B returns homes of both, A/unknown returns homes of A', async () => {
    await active('vallecito-home', {
      state: 'Estado Ficticio', city: 'Ciudad Imaginaria', neighborhood: 'Vallecito',
    });
    await active('lomas-home', {
      state: 'Estado Ficticio', city: 'Ciudad Imaginaria', neighborhood: 'Lomas Azules',
    });

    const both = await executeQuery(db, 'property.search',
      { locations: ['Vallecito/Lomas Azules'] }, context(accountA)) as SearchOut;
    expect(both.locations?.[0]).toEqual({
      text: 'Vallecito/Lomas Azules', matched: 'neighborhood',
      names: ['Lomas Azules, Ciudad Imaginaria', 'Vallecito, Ciudad Imaginaria'], suggestions: [],
    });
    expect(both.items.map((item) => item.name).sort()).toEqual(['lomas-home', 'vallecito-home']);

    const withUnknown = await executeQuery(db, 'property.search',
      { locations: ['Vallecito/Zzzzz'] }, context(accountA)) as SearchOut;
    expect(withUnknown.locations?.[0]).toEqual({
      text: 'Vallecito/Zzzzz', matched: 'neighborhood',
      names: ['Vallecito, Ciudad Imaginaria'], suggestions: [],
    });
    expect(withUnknown.items.map((item) => item.name)).toEqual(['vallecito-home']);
  });

  it('a name that contains a slash and matches whole is not split', async () => {
    await active('km-slash-home', {
      state: 'Estado Ficticio', city: 'Ciudad Imaginaria', neighborhood: 'Km 5/8',
    });
    await active('km-home', {
      state: 'Estado Ficticio', city: 'Ciudad Imaginaria', neighborhood: 'Km 5',
    });
    const result = await executeQuery(db, 'property.search',
      { locations: ['Km 5/8'] }, context(accountA)) as SearchOut;
    expect(result.locations?.[0]).toEqual({
      text: 'Km 5/8', matched: 'neighborhood',
      names: ['Km 5/8, Ciudad Imaginaria'], suggestions: [],
    });
    expect(result.items.map((item) => item.name)).toEqual(['km-slash-home']);
  });

  it('an exact Polanco in one city does not pull Polanco sections of another city', async () => {
    await active('polanco-cdmx-home', {
      state: 'Ciudad de México', city: 'Ciudad de México', neighborhood: 'Polanco',
    });
    await active('polanco-gdl-home', {
      state: 'Jalisco', city: 'Guadalajara', neighborhood: 'Polanco V Sección',
    });
    const result = await executeQuery(db, 'property.search',
      { locations: ['Polanco'] }, context(accountA)) as SearchOut;
    expect(result.locations?.[0]).toEqual({
      text: 'Polanco', matched: 'neighborhood',
      names: ['Polanco, Ciudad de México'], suggestions: [],
    });
    expect(result.items.map((item) => item.name)).toEqual(['polanco-cdmx-home']);
  });
});

describe('property.search locations under load', () => {
  let db: Db;

  const places = Array.from({ length: 10 }, (_, i) => ({
    state: `Estado ${i}`,
    city: `Ciudad ${i}`,
    neighborhood: `Colonia ${i}`,
  }));

  beforeEach(async () => {
    db = await freshDb();
    await db.execute(sql`
      insert into properties (
        id, account_id, kind, use, subtype, name, active,
        state, city, neighborhood, address_is_private
      )
      select
        ('00000000-0000-4000-8000-' || lpad((1000 + p.ord - 1)::text, 12, '0'))::uuid,
        ${accountA}::uuid,
        'building', 'residential', 'apartment_building',
        'Torre ' || p.ord, true,
        p.place->>'state', p.place->>'city', p.place->>'neighborhood', true
      from jsonb_array_elements(${JSON.stringify(places)}::jsonb)
        with ordinality as p(place, ord)
    `);
    await db.execute(sql`
      insert into properties (
        id, account_id, parent_id, kind, use, subtype, name, active
      )
      select
        ('00000000-0000-4000-8000-' || lpad((10000 + n)::text, 12, '0'))::uuid,
        ${accountA}::uuid,
        ('00000000-0000-4000-8000-' || lpad((1000 + (n / 300))::text, 12, '0'))::uuid,
        'unit', 'residential', 'apartment', 'Depto ' || n, true
      from generate_series(0, 2999) as n
    `);
    const zones = Array.from({ length: 50 }, (_, i) => {
      const place = places[i % places.length]!;
      return {
        id: `00000000-0000-4000-8000-${String(2000 + i).padStart(12, '0')}`,
        name: `Zona ${i}`,
        members: i % 2 === 0
          ? [{ neighborhood: place.neighborhood }, { state: place.state, city: place.city }]
          : [{ state: place.state, city: place.city, neighborhood: place.neighborhood }],
      };
    });
    await db.execute(sql`
      insert into zones (id, account_id, name, aliases, members)
      select
        (z->>'id')::uuid,
        ${accountA}::uuid,
        z->>'name',
        '{}'::text[],
        z->'members'
      from jsonb_array_elements(${JSON.stringify(zones)}::jsonb) as z
    `);
  });

  it('searches 5 zones and lists 50 zone counts over 3000 active units', async () => {
    type SearchOut = {
      items: Array<{ place: { state: string | null; city: string | null; neighborhood: string | null } }>;
      locations?: Array<{ text: string; matched: string; names: string[] }>;
    };
    type ListOut = { items: Array<{ name: string; active_properties: number }> };

    const texts = ['Zona 0', 'Zona 1', 'Zona 2', 'Zona 3', 'Zona 4'];
    const search = await executeQuery(db, 'property.search',
      { locations: texts, limit: 10 }, context(accountA)) as SearchOut;
    expect(search.locations).toEqual(texts.map((text) => ({
      text, matched: 'zone', names: [text], suggestions: [],
    })));
    expect(search.items).toHaveLength(10);
    expect(search.items.every((item) => [0, 1, 2, 3, 4].includes(
      Number(item.place.neighborhood?.replace('Colonia ', '')),
    ))).toBe(true);

    const listed = await executeQuery(db, 'zone.list', {}, context(accountA)) as ListOut;
    expect(listed.items).toHaveLength(50);
    expect(new Set(listed.items.map((zone) => zone.active_properties))).toEqual(new Set([301]));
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

describe('property places', () => {
  let db: Db;

  beforeEach(async () => {
    db = await freshDb();
  });

  const place = { state: 'Ciudad de México', city: 'Ciudad de México', neighborhood: 'Roma Norte' };

  it('shows place names on card and brief while a private address stays hidden', async () => {
    const id = await executeCommand(db, 'property.upsert', unit('place-private', {
      location: {
        ...place,
        address: 'Calle 5 #12, int. 3',
        address_private: true,
      },
    }), context(accountA)) as { property_id: string };

    const brief = await executeQuery(db, 'property.brief',
      { property_id: id.property_id }, context(accountA)) as {
      address: string | null;
      place: typeof place;
    };
    expect(brief.address).toBeNull();
    expect(brief.place).toEqual(place);
    expect(JSON.stringify(brief)).not.toContain('Calle 5 #12');

    const search = await executeQuery(db, 'property.search', {}, context(accountA)) as {
      items: Array<{ id: string; address: string | null; place: typeof place }>;
    };
    const card = search.items.find((item) => item.id === id.property_id);
    expect(card?.address).toBeNull();
    expect(card?.place).toEqual(place);
  });

  it('inherits place names from the building as one group', async () => {
    const building = await executeCommand(db, 'property.upsert', {
      ref_source: 'csv', ref_id: 'place-bld',
      kind: 'building',
      name: 'Torre',
      active: true,
      location: { ...place, neighborhood: 'Del Valle' },
    }, context(accountA)) as { property_id: string };
    const id = await executeCommand(db, 'property.upsert', unit('place-bld-unit', {
      parent_id: building.property_id,
      location: {},
    }), context(accountA)) as { property_id: string };

    const expected = { ...place, neighborhood: 'Del Valle' };
    const row = await executeQuery(db, 'property.get',
      { property_id: id.property_id }, context(accountA)) as {
      places_inherited: boolean;
      location: typeof place;
    };
    expect(row.places_inherited).toBe(true);
    expect(row.location).toMatchObject(expected);

    const search = await executeQuery(db, 'property.search', {}, context(accountA)) as {
      items: Array<{ id: string; place: typeof place }>;
    };
    expect(search.items.find((item) => item.id === id.property_id)?.place).toEqual(expected);

    const brief = await executeQuery(db, 'property.brief',
      { property_id: id.property_id }, context(accountA)) as { place: typeof place };
    expect(brief.place).toEqual(expected);
  });

  it('inherits from the development through a nameless building', async () => {
    const development = await executeCommand(db, 'property.upsert', {
      ref_source: 'csv', ref_id: 'place-dev',
      kind: 'development',
      name: 'Fraccionamiento',
      active: true,
      location: { ...place, state: 'Jalisco', city: 'Zapopan', neighborhood: 'Chapalita' },
    }, context(accountA)) as { property_id: string };
    const building = await executeCommand(db, 'property.upsert', {
      ref_source: 'csv', ref_id: 'place-mid-building',
      parent_id: development.property_id,
      kind: 'building',
      name: 'Edificio',
      active: true,
    }, context(accountA)) as { property_id: string };
    const id = await executeCommand(db, 'property.upsert', unit('place-dev-unit', {
      parent_id: building.property_id,
      location: {},
    }), context(accountA)) as { property_id: string };

    const expected = { state: 'Jalisco', city: 'Zapopan', neighborhood: 'Chapalita' };
    const row = await executeQuery(db, 'property.get',
      { property_id: id.property_id }, context(accountA)) as {
      places_inherited: boolean;
      location: typeof place;
    };
    expect(row.places_inherited).toBe(true);
    expect(row.location).toMatchObject(expected);

    const search = await executeQuery(db, 'property.search', {}, context(accountA)) as {
      items: Array<{ id: string; place: typeof place }>;
    };
    expect(search.items.find((item) => item.id === id.property_id)?.place).toEqual(expected);
  });

  it('never mixes its own partial place names with the ancestor names', async () => {
    const building = await executeCommand(db, 'property.upsert', {
      ref_source: 'csv', ref_id: 'place-partial-bld',
      kind: 'building',
      name: 'Torre parcial',
      active: true,
      location: { ...place, neighborhood: 'Del Valle' },
    }, context(accountA)) as { property_id: string };
    const id = await executeCommand(db, 'property.upsert', unit('place-partial-unit', {
      parent_id: building.property_id,
      location: { city: 'Guadalajara' },
    }), context(accountA)) as { property_id: string };

    const row = await executeQuery(db, 'property.get',
      { property_id: id.property_id }, context(accountA)) as {
      places_inherited: boolean;
      location: typeof place;
    };
    expect(row.places_inherited).toBe(false);
    expect(row.location).toMatchObject({ state: null, city: 'Guadalajara', neighborhood: null });

    const search = await executeQuery(db, 'property.search', {}, context(accountA)) as {
      items: Array<{ id: string; place: typeof place }>;
    };
    expect(search.items.find((item) => item.id === id.property_id)?.place)
      .toEqual({ state: null, city: 'Guadalajara', neighborhood: null });
  });

  it('keeps its own address and takes the inherited place names', async () => {
    const building = await executeCommand(db, 'property.upsert', {
      ref_source: 'csv', ref_id: 'place-own-addr-bld',
      kind: 'building',
      name: 'Torre con dirección',
      active: true,
      location: { ...place, neighborhood: 'Del Valle' },
    }, context(accountA)) as { property_id: string };
    const id = await executeCommand(db, 'property.upsert', unit('place-own-addr-unit', {
      parent_id: building.property_id,
      location: { address: 'Av. Reforma 222', address_private: false },
    }), context(accountA)) as { property_id: string };

    const expected = { ...place, neighborhood: 'Del Valle' };
    const row = await executeQuery(db, 'property.get',
      { property_id: id.property_id }, context(accountA)) as {
      location_inherited: boolean;
      places_inherited: boolean;
      location: { address: string | null; state: string | null; city: string | null; neighborhood: string | null };
    };
    expect(row.location_inherited).toBe(false);
    expect(row.places_inherited).toBe(true);
    expect(row.location).toMatchObject({ address: 'Av. Reforma 222', ...expected });

    const brief = await executeQuery(db, 'property.brief',
      { property_id: id.property_id }, context(accountA)) as {
      address: string | null;
      place: typeof place;
    };
    expect(brief.address).toBe('Av. Reforma 222');
    expect(brief.place).toEqual(expected);

    const search = await executeQuery(db, 'property.search', {}, context(accountA)) as {
      items: Array<{ id: string; address: string | null; place: typeof place }>;
    };
    const card = search.items.find((item) => item.id === id.property_id);
    expect(card?.address).toBe('Av. Reforma 222');
    expect(card?.place).toEqual(expected);
  });

  it('property.list returns the stored place names, not the inherited ones', async () => {
    const building = await executeCommand(db, 'property.upsert', {
      ref_source: 'csv', ref_id: 'place-list-bld',
      kind: 'building',
      name: 'Torre list',
      active: true,
      location: place,
    }, context(accountA)) as { property_id: string };
    const id = await executeCommand(db, 'property.upsert', unit('place-list-unit', {
      parent_id: building.property_id,
      location: {},
    }), context(accountA)) as { property_id: string };

    const list = await executeQuery(db, 'property.list', {}, context(accountA)) as {
      items: Array<{ id: string; location: typeof place }>;
    };
    expect(list.items.find((item) => item.id === id.property_id)?.location)
      .toMatchObject({ state: null, city: null, neighborhood: null });
    expect(list.items.find((item) => item.id === building.property_id)?.location)
      .toMatchObject(place);
  });
});

describe('property media', () => {
  let db: Db;

  beforeEach(async () => {
    db = await freshDb();
  });

  it('property.get returns all links with metadata, brief the first 10 without metadata, and the card only the count', async () => {
    const media = Array.from({ length: 12 }, (_, index) => ({
      type: (index % 2 === 0 ? 'image' : 'web_page') as 'image' | 'web_page',
      url: `https://cdn.example.com/${index}.jpg`,
      text: `Medio ${index + 1}`,
      ...(index === 0 ? { metadata: { secret_host_tag: 'no-debe-salir' } } : {}),
    }));
    const created = await executeCommand(db, 'property.upsert', unit('media-cap', { media }),
      context(accountA)) as { property_id: string };

    const get = await executeQuery(db, 'property.get', {
      property_id: created.property_id,
    }, context(accountA)) as { media: unknown[] };
    expect(get.media).toEqual(media);

    const brief = await executeQuery(db, 'property.brief', {
      property_id: created.property_id,
    }, context(accountA)) as { media: unknown[] };
    expect(brief.media).toEqual(media.slice(0, 10).map(({ metadata: _metadata, ...link }) => link));
    expect(JSON.stringify(brief)).not.toContain('no-debe-salir');
    expect((brief.media[0] as Record<string, unknown>)).not.toHaveProperty('metadata');

    const search = await executeQuery(db, 'property.search', {}, context(accountA)) as {
      items: Array<Record<string, unknown>>;
    };
    const card = search.items.find((item) => item.name === 'media-cap');
    expect(card?.media_count).toBe(12);
    expect(card).not.toHaveProperty('media');

    const list = await executeQuery(db, 'property.list', {}, context(accountA)) as {
      items: Array<Record<string, unknown>>;
    };
    const listed = list.items.find((item) => item.name === 'media-cap');
    expect(listed).not.toHaveProperty('media');
    expect(listed).not.toHaveProperty('media_count');
  });

  it('never inherits media from the parent', async () => {
    const parentMedia = [{
      type: 'image' as const,
      url: 'https://cdn.example.com/edificio.jpg',
      text: 'Fachada del edificio',
    }];
    const building = await executeCommand(db, 'property.upsert', {
      ref_source: 'csv', ref_id: 'media-parent',
      kind: 'building',
      name: 'Torre con medios',
      active: true,
      media: parentMedia,
    }, context(accountA)) as { property_id: string };
    const child = await executeCommand(db, 'property.upsert', unit('media-child', {
      parent_id: building.property_id,
    }), context(accountA)) as { property_id: string };

    const parentGet = await executeQuery(db, 'property.get', {
      property_id: building.property_id,
    }, context(accountA)) as { media: unknown[] };
    expect(parentGet.media).toEqual(parentMedia);

    const childGet = await executeQuery(db, 'property.get', {
      property_id: child.property_id,
    }, context(accountA)) as { media: unknown[] };
    expect(childGet.media).toEqual([]);

    const childBrief = await executeQuery(db, 'property.brief', {
      property_id: child.property_id,
    }, context(accountA)) as { media: unknown[] };
    expect(childBrief.media).toEqual([]);

    const search = await executeQuery(db, 'property.search', {}, context(accountA)) as {
      items: Array<{ name: string; media_count: number }>;
    };
    expect(search.items.find((item) => item.name === 'media-child')?.media_count).toBe(0);
  });
});
