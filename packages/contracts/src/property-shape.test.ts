import { describe, expect, it } from 'vitest';
import {
  CANONICAL_PROPERTY_KINDS,
  CanonicalCharge,
  CanonicalSpecInput,
  deliveryDateLabel,
  deliveryPeriodEnd,
  PropertyKind,
  ProjectFields,
  PropertyDelivery,
  PropertyFinancials,
  PropertyLocation,
  parentKindAllowed,
  projectMemberAllowed,
  subtypeAllowed,
} from './property-shape.ts';

const sale = { type: 'sale' as const, price: 4_500_000, currency: 'MXN' };
const rental = { type: 'rental' as const, price: 25_000, currency: 'MXN', rental_period: 'month' as const };

describe('property shape', () => {
  it('accepts a unit under a development', () => {
    expect(parentKindAllowed('unit', 'development')).toBe(true);
  });

  it('refuses a house under a building', () => {
    expect(parentKindAllowed('house', 'building')).toBe(false);
  });

  it('never gives development a parent', () => {
    for (const parent of CANONICAL_PROPERTY_KINDS) {
      expect(parentKindAllowed('development', parent)).toBe(false);
    }
  });

  it('accepts a root development into a project but never a unit', () => {
    expect(projectMemberAllowed('development', false)).toBe(true);
    expect(projectMemberAllowed('unit', false)).toBe(false);
    expect(projectMemberAllowed('unit', true)).toBe(false);
  });

  it('refuses a member kind that has a parent', () => {
    expect(projectMemberAllowed('house', true)).toBe(false);
  });

  it('parses every canonical property kind, including development', () => {
    for (const kind of CANONICAL_PROPERTY_KINDS) {
      expect(PropertyKind.safeParse(kind).success).toBe(true);
    }
    expect(CANONICAL_PROPERTY_KINDS).toContain('development');
  });

  it('refuses a project name that is empty or blank', () => {
    expect(ProjectFields.safeParse({ name: '' }).success).toBe(false);
    expect(ProjectFields.safeParse({ name: '   ' }).success).toBe(false);
  });

  it('accepts name and developer_name without a description', () => {
    const parsed = ProjectFields.parse({ name: 'Torres del Sol', developer_name: 'Grupo X' });
    expect(parsed.description).toBeUndefined();
  });

  it('accepts a unit parking subtype and refuses one from another kind', () => {
    expect(subtypeAllowed('unit', 'parking')).toBe(true);
    expect(subtypeAllowed('unit', 'villa')).toBe(false);
  });

  it('refuses a building subtype that no longer exists and any development subtype', () => {
    expect(subtypeAllowed('building', 'residential')).toBe(false);
    expect(subtypeAllowed('development', 'residential')).toBe(false);
    expect(subtypeAllowed('development', 'urban_lot')).toBe(false);
  });

  it('refuses an unknown spec key', () => {
    expect(CanonicalSpecInput.safeParse({ key: 'wine_cellar', scope: 'unit', value: 1 }).success).toBe(false);
  });

  it('accepts the exposure spec and refuses the removed and renamed keys', () => {
    expect(CanonicalSpecInput.safeParse({ key: 'exposure', scope: 'unit', value: 'exterior' }).success).toBe(true);
    expect(CanonicalSpecInput.safeParse({ key: 'orientation', scope: 'unit', value: 'exterior' }).success).toBe(false);
    expect(CanonicalSpecInput.safeParse({ key: 'usage_weeks_per_year', scope: 'unit', value: 4 }).success).toBe(false);
    expect(CanonicalSpecInput.safeParse({ key: 'usage_schedule', scope: 'unit', value: 'fixed' }).success).toBe(false);
    expect(CanonicalSpecInput.safeParse({ key: 'service_room', scope: 'unit', value: true }).success).toBe(false);
  });

  it('refuses bathrooms with a foreign unit', () => {
    expect(CanonicalSpecInput.safeParse({ key: 'bathrooms', scope: 'unit', value: 2, unit: 'rooms' }).success).toBe(false);
  });

  it('fills m2 for built_area without a unit', () => {
    const parsed = CanonicalSpecInput.parse({ key: 'built_area', scope: 'unit', value: 120 });
    expect(parsed.unit).toBe('m2');
  });

  it('accepts pool in group scope but refuses a non-boolean value', () => {
    expect(CanonicalSpecInput.safeParse({ key: 'pool', scope: 'group', value: true }).success).toBe(true);
    expect(CanonicalSpecInput.safeParse({ key: 'pool', scope: 'group', value: 'yes' }).success).toBe(false);
  });

  it('refuses bedrooms in group scope', () => {
    expect(CanonicalSpecInput.safeParse({ key: 'bedrooms', scope: 'group', value: 3 }).success).toBe(false);
  });

  it('refuses an enum value outside the list', () => {
    expect(CanonicalSpecInput.safeParse({ key: 'condition', scope: 'unit', value: 'broken' }).success).toBe(false);
  });

  it('refuses the removed money spec keys', () => {
    expect(CanonicalSpecInput.safeParse({ key: 'maintenance_fee', scope: 'unit', value: 1500 }).success).toBe(false);
    expect(CanonicalSpecInput.safeParse({ key: 'property_tax', scope: 'unit', value: 8000 }).success).toBe(false);
  });

  it('parses a valid charge and uppercases the currency', () => {
    const parsed = CanonicalCharge.parse({ kind: 'deposit', amount: 15000, currency: 'mxn', period: 'once', operation: 'rental' });
    expect(parsed).toEqual({ kind: 'deposit', amount: 15000, currency: 'MXN', period: 'once', operation: 'rental' });
    expect(PropertyFinancials.safeParse({ operations: [], charges: [{ kind: 'maintenance_fee', amount: 2500, currency: 'MXN', period: 'month' }] }).success).toBe(true);
  });

  it('rounds the charge amount to 2 decimals', () => {
    expect(CanonicalCharge.parse({ kind: 'maintenance_fee', amount: 0.005, currency: 'MXN', period: 'month' }).amount).toBe(0.01);
    expect(CanonicalCharge.parse({ kind: 'maintenance_fee', amount: 2500.333, currency: 'MXN', period: 'month' }).amount).toBe(2500.33);
  });

  it('refuses duplicate charges by kind and operation', () => {
    const charges = [
      { kind: 'maintenance_fee', amount: 2500, currency: 'MXN', period: 'month' },
      { kind: 'maintenance_fee', amount: 3000, currency: 'MXN', period: 'month' },
    ];
    expect(PropertyFinancials.safeParse({ operations: [], charges }).success).toBe(false);
  });

  it('allows the same kind tied to sale and rental', () => {
    const charges = [
      { kind: 'agency_fee', amount: 10000, currency: 'MXN', period: 'once', operation: 'sale' },
      { kind: 'agency_fee', amount: 5000, currency: 'MXN', period: 'once', operation: 'rental' },
    ];
    expect(PropertyFinancials.safeParse({ operations: [], charges }).success).toBe(true);
  });

  it('refuses a charge outside its closed lists or bounds', () => {
    expect(CanonicalCharge.safeParse({ kind: 'tip', amount: 100, currency: 'MXN', period: 'month' }).success).toBe(false);
    expect(CanonicalCharge.safeParse({ kind: 'deposit', amount: 100, currency: 'MXN', period: 'week' }).success).toBe(false);
    expect(CanonicalCharge.safeParse({ kind: 'deposit', amount: -1, currency: 'MXN', period: 'once' }).success).toBe(false);
    expect(CanonicalCharge.safeParse({ kind: 'deposit', amount: 1, currency: 'MXN', period: 'once', operation: 'swap' }).success).toBe(false);
  });

  it('refuses a measure past the numeric(14,4) storage bound', () => {
    expect(CanonicalSpecInput.safeParse({ key: 'energy_consumption', scope: 'unit', value: 10_000_000_000 }).success).toBe(false);
    expect(CanonicalSpecInput.safeParse({ key: 'energy_consumption', scope: 'unit', value: 9_999_999_999.9999 }).success).toBe(true);
  });

  it('refuses latitude without longitude and accepts both', () => {
    expect(PropertyLocation.safeParse({ latitude: 19.4 }).success).toBe(false);
    expect(PropertyLocation.safeParse({ latitude: 19.4, longitude: -99.1 }).success).toBe(true);
  });

  it('refuses a null latitude with a present longitude', () => {
    expect(PropertyLocation.safeParse({ latitude: null, longitude: 5 }).success).toBe(false);
  });

  it('accepts an address with a private flag, with or without coordinates', () => {
    const parsed = PropertyLocation.parse({ latitude: 19.4, longitude: -99.1, address: 'Torre B, piso 12', address_private: true });
    expect(parsed.address).toBe('Torre B, piso 12');
    expect(parsed.address_private).toBe(true);
    expect(PropertyLocation.safeParse({ address: 'Colonia Roma, CDMX', address_private: false }).success).toBe(true);
  });

  // z.object's default mode strips unknown keys, so keys the shape no longer
  // carries (the old precision, floor) are dropped, not refused.
  it('strips keys the location shape no longer carries', () => {
    const parsed = PropertyLocation.parse({ precision: 'exact', floor: 3 });
    expect(parsed).toEqual({});
  });

  it('accepts an address-only location without coordinates', () => {
    const parsed = PropertyLocation.parse({ address: 'Colonia Roma, CDMX' });
    expect(parsed.latitude).toBeUndefined();
    expect(parsed.address_private).toBeUndefined();
  });

  it('trims place names and keeps them optional and nullable within 1..120', () => {
    const parsed = PropertyLocation.parse({ state: '  Jalisco  ', city: null, neighborhood: 'Centro' });
    expect(parsed).toEqual({ state: 'Jalisco', city: null, neighborhood: 'Centro' });
    expect(PropertyLocation.parse({}).state).toBeUndefined();
    expect(PropertyLocation.safeParse({ state: '' }).success).toBe(false);
    expect(PropertyLocation.safeParse({ city: '   ' }).success).toBe(false);
    expect(PropertyLocation.safeParse({ neighborhood: 'x'.repeat(121) }).success).toBe(false);
    expect(PropertyLocation.safeParse({ neighborhood: 'x'.repeat(120) }).success).toBe(true);
  });

  it('keeps omitted address_private undefined', () => {
    expect(PropertyLocation.parse({ address: 'Calle 5 #12' }).address_private).toBeUndefined();
  });

  it('refuses date_precision without a date', () => {
    expect(PropertyDelivery.safeParse({ stage: 'presale', date_precision: 'quarter' }).success).toBe(false);
  });

  it('refuses a month date that is not day 01 and accepts one that is', () => {
    expect(PropertyDelivery.safeParse({ stage: 'presale', date: '2027-03-15', date_precision: 'month' }).success).toBe(false);
    expect(PropertyDelivery.safeParse({ stage: 'presale', date: '2027-03-01', date_precision: 'month' }).success).toBe(true);
  });

  it('accepts a quarter start and refuses any other day of the quarter', () => {
    expect(PropertyDelivery.safeParse({ stage: 'presale', date: '2027-07-01', date_precision: 'quarter' }).success).toBe(true);
    expect(PropertyDelivery.safeParse({ stage: 'presale', date: '2027-08-01', date_precision: 'quarter' }).success).toBe(false);
  });

  it('accepts Jan 01 for a year precision and refuses anything else', () => {
    expect(PropertyDelivery.safeParse({ stage: 'presale', date: '2028-01-01', date_precision: 'year' }).success).toBe(true);
    expect(PropertyDelivery.safeParse({ stage: 'presale', date: '2028-02-01', date_precision: 'year' }).success).toBe(false);
  });

  it('defaults a date without precision to day', () => {
    const parsed = PropertyDelivery.parse({ stage: 'presale', date: '2027-03-15' });
    expect(parsed.date_precision).toBe('day');
  });

  it('computes the period end for each precision', () => {
    expect(deliveryPeriodEnd('2027-03-15', 'day')).toBe('2027-03-15');
    expect(deliveryPeriodEnd('2027-02-01', 'month')).toBe('2027-02-28');
    expect(deliveryPeriodEnd('2028-02-01', 'month')).toBe('2028-02-29');
    expect(deliveryPeriodEnd('2027-07-01', 'quarter')).toBe('2027-09-30');
    expect(deliveryPeriodEnd('2027-10-01', 'quarter')).toBe('2027-12-31');
    expect(deliveryPeriodEnd('2027-01-01', 'year')).toBe('2027-12-31');
  });

  it('refuses rental fields on a sale and vice versa', () => {
    expect(PropertyFinancials.safeParse({ operations: [{ ...rental, financing: ['cash'] }] }).success).toBe(false);
    expect(PropertyFinancials.safeParse({ operations: [{ ...sale, rental_period: 'month' }] }).success).toBe(false);
  });

  it('accepts one monthly and one nightly rental together', () => {
    expect(PropertyFinancials.safeParse({
      operations: [rental, { ...rental, rental_period: 'night' as const }],
    }).success).toBe(true);
  });

  it('refuses two rentals without a period as an implicit month duplicate', () => {
    const noPeriod = { type: 'rental' as const, price: 25_000, currency: 'MXN' };
    expect(PropertyFinancials.safeParse({ operations: [noPeriod, noPeriod] }).success).toBe(false);
  });

  it('refuses more than 4 operations', () => {
    expect(PropertyFinancials.safeParse({
      operations: [
        sale,
        rental,
        { ...rental, rental_period: 'week' as const },
        { ...rental, rental_period: 'night' as const },
        { ...rental, rental_period: 'week' as const },
      ],
    }).success).toBe(false);
  });
});

describe('deliveryDateLabel', () => {
  it('labels a day precision with the stored day', () => {
    expect(deliveryDateLabel('2027-03-15', 'day', 'es-MX')).toBe('15 de marzo de 2027');
    expect(deliveryDateLabel('2027-03-15', 'day', 'en')).toBe('March 15, 2027');
  });

  it('labels a month precision with month and year', () => {
    expect(deliveryDateLabel('2027-03-01', 'month', 'es-MX')).toBe('marzo de 2027');
    expect(deliveryDateLabel('2027-03-01', 'month', 'en')).toBe('March 2027');
  });

  it('does not remap years below 100 into the 1900s', () => {
    // Date.UTC maps year 99 to 1999; the label must keep the stored year
    const label = deliveryDateLabel('0099-02-01', 'month', 'es-MX');
    expect(label).not.toContain('1999');
    expect(label).toContain('99');
  });

  it('labels a quarter precision with the ordinal in Spanish and Q-notation in English', () => {
    expect(deliveryDateLabel('2027-07-01', 'quarter', 'es-MX')).toBe('3er trimestre de 2027');
    expect(deliveryDateLabel('2027-07-01', 'quarter', 'es-ES')).toBe('3er trimestre de 2027');
    expect(deliveryDateLabel('2027-07-01', 'quarter', 'en')).toBe('Q3 2027');
  });

  it('labels a year precision with the year alone', () => {
    expect(deliveryDateLabel('2027-01-01', 'year', 'es-MX')).toBe('2027');
    expect(deliveryDateLabel('2027-01-01', 'year', 'en')).toBe('2027');
  });
});
