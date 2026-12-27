import { describe, expect, it } from 'vitest';
import { needsMainUse, nearestHomes, openSearch, relaxedSearches, type SearchInput } from './closest-homes.ts';

const FULL: SearchInput = {
  operation: 'rental',
  rental_period: 'month',
  kind: 'unit',
  subtype: 'apartment',
  use: 'residential',
  project_id: '018f0000-0000-7000-8000-000000000001',
  bedrooms_min: 2,
  price_min: 5000,
  price_max: 18000,
  currency: 'MXN',
  locations: ['Roma Norte'],
  limit: 5,
};

describe('relaxedSearches', () => {
  it('lists the steps in order with the names of what does not match', () => {
    const steps = relaxedSearches(FULL, {});

    expect(steps.map((step) => step.differs)).toEqual([
      ['bedrooms'],
      ['price'],
      ['location'],
      ['bedrooms', 'price'],
      ['location', 'bedrooms', 'price'],
    ]);
  });

  it('drops bedrooms_min for the bedrooms step and keeps every other filter', () => {
    const [bedrooms] = relaxedSearches(FULL, {});

    expect(bedrooms?.input).toEqual({ ...FULL, bedrooms_min: undefined, limit: 10 });
    expect(bedrooms?.input).not.toHaveProperty('bedrooms_min');
  });

  it('widens price_max by 30% and drops price_min for the price step', () => {
    const price = relaxedSearches(FULL, {})[1];

    expect(price?.input.price_max).toBeCloseTo(23400);
    expect(price?.input).not.toHaveProperty('price_min');
    expect(price?.input.bedrooms_min).toBe(2);
    expect(price?.input.limit).toBe(10);
  });

  it('drops locations and uses the input currency for the location step', () => {
    const location = relaxedSearches(FULL, {})[2];

    expect(location?.input).not.toHaveProperty('locations');
    expect(location?.input.currency).toBe('MXN');
    expect(location?.input).toMatchObject({
      operation: 'rental', rental_period: 'month', kind: 'unit', subtype: 'apartment',
      use: 'residential', project_id: FULL.project_id, limit: 10,
    });
  });

  it('combines the bedrooms and price steps in the last step', () => {
    const both = relaxedSearches(FULL, {})[3];

    expect(both?.input).not.toHaveProperty('bedrooms_min');
    expect(both?.input).not.toHaveProperty('price_min');
    expect(both?.input.price_max).toBeCloseTo(23400);
  });

  it('skips the location step without a kind or subtype', () => {
    const steps = relaxedSearches({ ...FULL, kind: undefined, subtype: undefined }, {});

    expect(steps.map((step) => step.differs)).toEqual([['bedrooms'], ['price'], ['bedrooms', 'price']]);
  });

  it('skips the location step when neither the input nor the account has a currency', () => {
    const steps = relaxedSearches({ ...FULL, currency: undefined }, {});

    expect(steps.map((step) => step.differs)).toEqual([['bedrooms'], ['price'], ['bedrooms', 'price']]);
  });

  it('runs no step that drops the place or widens the price without an operation', () => {
    const steps = relaxedSearches(
      { locations: ['Roma Norte'], kind: 'unit', price_max: 18000, limit: 5 },
      { currency: 'MXN' },
    );

    expect(steps).toEqual([]);
  });

  it('keeps the bedrooms step without an operation', () => {
    const steps = relaxedSearches({ locations: ['Roma Norte'], bedrooms_min: 2, limit: 5 }, {});

    expect(steps.map((step) => step.differs)).toEqual([['bedrooms']]);
  });

  it('uses the same currency for the last step as for the location step', () => {
    const last = relaxedSearches({ ...FULL, currency: undefined }, { currency: 'EUR' }).at(-1);

    expect(last?.differs).toEqual(['location', 'bedrooms', 'price']);
    expect(last?.input.currency).toBe('EUR');
  });

  it('keeps the first three homes whose name, place and prices differ', () => {
    const home = (name: string, price: number, city = 'Puebla') => ({
      name, place: { city, state: null, neighborhood: null }, operations: [{ price }],
    });
    const kept = nearestHomes([
      home('Casa Lirio', 100),
      home('Casa Lirio', 100),
      home('Casa Lirio', 120),
      home('Depto Ceiba', 90, 'Toluca'),
      home('Loft Nogal', 80),
    ]);

    expect(kept).toEqual([
      home('Casa Lirio', 100),
      home('Casa Lirio', 120),
      home('Depto Ceiba', 90, 'Toluca'),
    ]);
  });

  it('completes a bare place search from the saved qualification', () => {
    const steps = relaxedSearches(
      { locations: ['Roma Norte'], limit: 5 },
      { qualification: { operation: 'rental', kind: 'unit', budget_max: 18000, currency: 'MXN' } },
    );

    expect(steps.map((step) => step.differs)).toEqual([['price'], ['location'], ['location', 'price']]);
    expect(steps[1]?.input).toMatchObject({
      operation: 'rental', kind: 'unit', currency: 'MXN', price_max: 18000, limit: 10,
    });
    expect(steps[1]?.input).not.toHaveProperty('locations');
    expect(steps[2]?.input.price_max).toBeCloseTo(23400);
  });

  it('takes no subtype from the saved qualification when the input kind differs', () => {
    const steps = relaxedSearches(
      { kind: 'terrain', operation: 'rental', locations: ['Roma Norte'], limit: 5 },
      { qualification: { kind: 'unit', subtype: 'apartment', currency: 'MXN' } },
    );

    expect(steps[0]?.differs).toEqual(['location']);
    expect(steps[0]?.input).not.toHaveProperty('subtype');
  });

  it('gives no location step when no operation is known', () => {
    const steps = relaxedSearches({ locations: ['Roma Norte'], kind: 'unit', limit: 5 }, { currency: 'MXN' });

    expect(steps).toEqual([]);
  });

  it('lets the input win over the saved qualification', () => {
    const [price] = relaxedSearches(
      { operation: 'sale', price_max: 9000, limit: 5 },
      { qualification: { operation: 'rental', budget_max: 20000 } },
    );

    expect(price?.input.operation).toBe('sale');
    expect(price?.input.price_max).toBeCloseTo(11700);
  });

  it('takes the account currency for the location step when the input has none', () => {
    const steps = relaxedSearches({ ...FULL, currency: undefined }, { currency: 'USD' });

    expect(steps[2]?.differs).toEqual(['location']);
    expect(steps[2]?.input.currency).toBe('USD');
  });

  it('returns nothing for a name search', () => {
    expect(relaxedSearches({ name: 'Casa Lirio', limit: 5 }, {})).toEqual([]);
  });
});

describe('needsMainUse', () => {
  it('needs the main use only for an empty input with no use, kind or subtype saved', () => {
    expect(needsMainUse({ limit: 5 }, {})).toBe(true);
    expect(needsMainUse({ limit: 5 }, { budget_max: 1000 })).toBe(true);
    expect(needsMainUse({ limit: 5 }, { use: 'commercial' })).toBe(false);
    expect(needsMainUse({ limit: 5 }, { kind: 'unit' })).toBe(false);
    expect(needsMainUse({ limit: 5 }, { subtype: 'office' })).toBe(false);
    expect(needsMainUse({ operation: 'sale', limit: 5 }, {})).toBe(false);
  });
});

describe('openSearch', () => {
  it('gives the account currency and the account main use when only limit is sent', () => {
    expect(openSearch({ limit: 5 }, { currency: 'MXN', mainUse: 'residential' }))
      .toEqual({ limit: 5, currency: 'MXN', use: 'residential' });
  });

  it('gives no use when the account has no main use', () => {
    expect(openSearch({ limit: 5 }, { currency: 'MXN', mainUse: null })).toEqual({ limit: 5, currency: 'MXN' });
  });

  it('lets the saved qualification win over the defaults', () => {
    const search = openSearch(
      { limit: 5 },
      { qualification: { operation: 'rental', budget_max: 18000, currency: 'MXN', kind: 'unit' }, currency: 'USD' },
    );

    expect(search).toEqual({ limit: 5, operation: 'rental', price_max: 18000, currency: 'MXN', kind: 'unit' });
  });

  it('gives the saved use over residential when the qualification has only a use', () => {
    expect(openSearch({ limit: 5 }, { qualification: { use: 'commercial' }, mainUse: 'residential' }))
      .toEqual({ limit: 5, use: 'commercial' });
  });

  it('gives no main use when the lead names a kind or subtype', () => {
    expect(openSearch({ limit: 5 }, { qualification: { kind: 'unit' }, mainUse: 'residential' }))
      .toEqual({ limit: 5, kind: 'unit' });
  });

  it('gives null for any filter', () => {
    expect(openSearch({ locations: ['Roma Norte'], limit: 5 }, { currency: 'MXN' })).toBeNull();
  });

  it('gives null for a name', () => {
    expect(openSearch({ name: 'Casa Lirio', limit: 5 }, { currency: 'MXN' })).toBeNull();
  });

  it('adds only the account currency to an operation filter', () => {
    expect(openSearch({ operation: 'sale', limit: 5 }, { currency: 'MXN' })).toEqual({
      operation: 'sale', limit: 5, currency: 'MXN',
    });
  });

  it('gives the saved currency over the account currency for an operation filter', () => {
    expect(openSearch({ operation: 'sale', limit: 5 }, { qualification: { currency: 'EUR' }, currency: 'MXN' }))
      .toEqual({ operation: 'sale', limit: 5, currency: 'EUR' });
  });

  it('gives null for an operation filter when neither currency is known', () => {
    expect(openSearch({ operation: 'sale', limit: 5 }, {})).toBeNull();
  });

  it('gives null for a project, a place or a currency in the input', () => {
    const currency = { currency: 'MXN' };
    const inputs: SearchInput[] = [
      { operation: 'sale', project_id: '018f0000-0000-7000-8000-000000000001', limit: 5 },
      { operation: 'sale', locations: ['Roma Norte'], limit: 5 },
      { operation: 'sale', currency: 'EUR', limit: 5 },
    ];
    for (const input of inputs) {
      expect(openSearch(input, currency)).toBeNull();
    }
  });
});
