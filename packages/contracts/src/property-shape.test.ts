import { describe, expect, it } from 'vitest';
import {
  CANONICAL_PROPERTY_KINDS,
  CanonicalSpecInput,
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

  it('accepts a fractional unit subtype and refuses one from another kind', () => {
    expect(subtypeAllowed('unit', 'fraction')).toBe(true);
    expect(subtypeAllowed('unit', 'villa')).toBe(false);
  });

  it('refuses an unknown spec key', () => {
    expect(CanonicalSpecInput.safeParse({ key: 'wine_cellar', scope: 'unit', value: 1 }).success).toBe(false);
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

  it('uppercases a lowercase money currency', () => {
    const parsed = CanonicalSpecInput.parse({ key: 'maintenance_fee', scope: 'unit', value: 1500, unit: 'mxn/month' });
    expect(parsed.unit).toBe('MXN/month');
  });

  it('refuses a money unit per week', () => {
    expect(CanonicalSpecInput.safeParse({ key: 'maintenance_fee', scope: 'unit', value: 1500, unit: 'MXN/week' }).success).toBe(false);
  });

  it('refuses usage weeks outside 1..52', () => {
    expect(CanonicalSpecInput.safeParse({ key: 'usage_weeks_per_year', scope: 'unit', value: 0 }).success).toBe(false);
    expect(CanonicalSpecInput.safeParse({ key: 'usage_weeks_per_year', scope: 'unit', value: 53 }).success).toBe(false);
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
