import { z } from 'zod';
import { OperationType, SpecScope } from './common.ts';
import type { VocabularyLocale } from './vocabulary/keys.ts';

export const CANONICAL_PROPERTY_KINDS = ['terrain', 'house', 'building', 'unit', 'development'] as const;
export const PropertyKind = z.enum(CANONICAL_PROPERTY_KINDS);
export type PropertyKind = z.infer<typeof PropertyKind>;

/** Kinds a project may hold as members. `unit` is never a member. */
export const PROJECT_MEMBER_KINDS = ['development', 'building', 'house', 'terrain'] as const;

export function projectMemberAllowed(kind: PropertyKind, hasParent: boolean): boolean {
  return (PROJECT_MEMBER_KINDS as readonly PropertyKind[]).includes(kind) && !hasParent;
}

/** Child kind → kinds allowed as its parent. `development` is always a root. */
export const PROPERTY_PARENT_KINDS = {
  unit: ['building', 'development'],
  house: ['development'],
  terrain: ['development'],
  building: ['development'],
  development: [],
} as const;

export function parentKindAllowed(child: PropertyKind, parent: PropertyKind): boolean {
  return (PROPERTY_PARENT_KINDS[child] as readonly PropertyKind[]).includes(parent);
}

export const PROPERTY_USES = ['residential', 'commercial', 'industrial', 'mixed', 'agricultural', 'tourist'] as const;
export const PropertyUse = z.enum(PROPERTY_USES);
export type PropertyUse = z.infer<typeof PropertyUse>;

export const PROPERTY_SUBTYPES = {
  terrain: ['urban_lot', 'rustic'],
  house: ['detached', 'semi_detached', 'townhouse', 'villa', 'bungalow'],
  building: ['office_building', 'hotel', 'warehouse'],
  unit: ['apartment', 'penthouse', 'studio', 'loft', 'duplex', 'ground_floor', 'office', 'retail', 'parking', 'storage', 'room'],
  development: [],
} as const;

export function subtypeAllowed(kind: PropertyKind, subtype: string): boolean {
  return (PROPERTY_SUBTYPES[kind] as readonly string[]).includes(subtype);
}

/**
 * Closed spec catalog. Unknown keys are refused; free wording goes to description.
 * `scopes` are the SpecScopes a key accepts; `unit` is the canonical unit when one exists.
 */
export const SPEC_CATALOG = {
  bedrooms: { type: 'count', scopes: ['unit'] },
  bathrooms: { type: 'count', scopes: ['unit'] },
  half_bathrooms: { type: 'count', scopes: ['unit'] },
  parking_spaces: { type: 'count', scopes: ['unit'] },
  levels: { type: 'count', scopes: ['unit'] },
  service_rooms: { type: 'count', scopes: ['unit'] },
  dwellings_allowed: { type: 'count', scopes: ['unit'] },

  built_area: { type: 'area', scopes: ['unit'], unit: 'm2' },
  usable_area: { type: 'area', scopes: ['unit'], unit: 'm2' },
  lot_area: { type: 'area', scopes: ['unit'], unit: 'm2' },
  terrace_area: { type: 'area', scopes: ['unit'], unit: 'm2' },
  balcony_area: { type: 'area', scopes: ['unit'], unit: 'm2' },
  garden_area: { type: 'area', scopes: ['unit'], unit: 'm2' },
  rooftop_area: { type: 'area', scopes: ['unit'], unit: 'm2' },
  storage_area: { type: 'area', scopes: ['unit'], unit: 'm2' },
  buildable_area: { type: 'area', scopes: ['unit'], unit: 'm2' },

  year_built: { type: 'year', scopes: ['unit'] },

  condition: { type: 'enum', scopes: ['unit'], values: ['new', 'used', 'renovated', 'needs_renovation'] },
  furnishing: { type: 'enum', scopes: ['unit'], values: ['furnished', 'semi_furnished', 'unfurnished'] },
  exposure: { type: 'enum', scopes: ['unit'], values: ['exterior', 'interior'] },
  energy_rating: {
    type: 'enum', scopes: ['unit'],
    values: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'in_process', 'exempt'],
  },
  emissions_rating: {
    type: 'enum', scopes: ['unit'],
    values: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'in_process', 'exempt'],
  },
  land_tenure: { type: 'enum', scopes: ['unit'], values: ['private', 'ejido', 'communal'] },

  energy_consumption: { type: 'measure', scopes: ['unit'], unit: 'kWh/m2/year' },
  emissions: { type: 'measure', scopes: ['unit'], unit: 'kgCO2/m2/year' },

  terrace: { type: 'bool', scopes: ['unit'] },
  balcony: { type: 'bool', scopes: ['unit'] },
  ac: { type: 'bool', scopes: ['unit'] },
  heating: { type: 'bool', scopes: ['unit'] },
  fireplace: { type: 'bool', scopes: ['unit'] },
  walk_in_closet: { type: 'bool', scopes: ['unit'] },
  appliances: { type: 'bool', scopes: ['unit'] },
  pet_friendly: { type: 'bool', scopes: ['unit'] },
  storage_room: { type: 'bool', scopes: ['unit'] },

  pool: { type: 'bool', scopes: ['unit', 'group'] },
  gym: { type: 'bool', scopes: ['unit', 'group'] },
  elevator: { type: 'bool', scopes: ['unit', 'group'] },
  security: { type: 'bool', scopes: ['unit', 'group'] },
  access_control: { type: 'bool', scopes: ['unit', 'group'] },
  concierge: { type: 'bool', scopes: ['unit', 'group'] },
  garden: { type: 'bool', scopes: ['unit', 'group'] },
  rooftop: { type: 'bool', scopes: ['unit', 'group'] },
  playground: { type: 'bool', scopes: ['unit', 'group'] },
  party_room: { type: 'bool', scopes: ['unit', 'group'] },
  bbq_area: { type: 'bool', scopes: ['unit', 'group'] },
  coworking: { type: 'bool', scopes: ['unit', 'group'] },
  ev_charging: { type: 'bool', scopes: ['unit', 'group'] },
  visitor_parking: { type: 'bool', scopes: ['unit', 'group'] },
  spa: { type: 'bool', scopes: ['unit', 'group'] },
  padel_court: { type: 'bool', scopes: ['unit', 'group'] },
  tennis_court: { type: 'bool', scopes: ['unit', 'group'] },
} as const;

export type SpecKey = keyof typeof SPEC_CATALOG;
export const SpecKey = z.enum(Object.keys(SPEC_CATALOG) as unknown as [SpecKey, ...SpecKey[]]);

/** Largest value `property_specs.value_number` numeric(14,4) holds; a bigger insert fails with a 500. */
const MEASURE_MAX = 9_999_999_999.9999;

/** The unit a parsed spec carries: the key's fixed unit for area/measure. */
function canonicalSpecUnit(key: SpecKey, unit: string | undefined): string | undefined {
  const entry = SPEC_CATALOG[key];
  if (entry.type === 'area' || entry.type === 'measure') return entry.unit;
  return undefined;
}

export const CanonicalSpecInput = z.object({
  key: SpecKey,
  scope: SpecScope,
  value: z.union([z.number(), z.string(), z.boolean()]),
  unit: z.string().max(20).optional(),
}).superRefine((input, ctx) => {
  const entry = SPEC_CATALOG[input.key];
  const { value } = input;
  if (!(entry.scopes as readonly string[]).includes(input.scope)) {
    ctx.addIssue({ code: 'custom', message: `key ${input.key} does not allow scope ${input.scope}`, path: ['scope'] });
  }
  switch (entry.type) {
    case 'count':
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 999) {
        ctx.addIssue({ code: 'custom', message: 'count expects an integer 0..999', path: ['value'] });
      }
      break;
    case 'area':
      if (typeof value !== 'number' || value <= 0 || value > 10_000_000) {
        ctx.addIssue({ code: 'custom', message: 'area expects a number > 0 and <= 10000000', path: ['value'] });
      }
      break;
    case 'year':
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 1800 || value > 2100) {
        ctx.addIssue({ code: 'custom', message: 'year expects an integer 1800..2100', path: ['value'] });
      }
      break;
    case 'enum':
      if (typeof value !== 'string' || !(entry.values as readonly string[]).includes(value)) {
        ctx.addIssue({ code: 'custom', message: `value must be one of ${entry.values.join(', ')}`, path: ['value'] });
      }
      break;
    case 'bool':
      if (typeof value !== 'boolean') {
        ctx.addIssue({ code: 'custom', message: 'bool expects true or false', path: ['value'] });
      }
      break;
    case 'measure':
      if (typeof value !== 'number' || value < 0 || value > MEASURE_MAX) {
        ctx.addIssue({ code: 'custom', message: 'measure expects a number >= 0 and <= 9999999999.9999', path: ['value'] });
      }
      break;
  }
  if (entry.type === 'area' || entry.type === 'measure') {
    if (input.unit !== undefined && input.unit !== entry.unit) {
      ctx.addIssue({ code: 'custom', message: `unit must be ${entry.unit}`, path: ['unit'] });
    }
  } else if (input.unit !== undefined) {
    ctx.addIssue({ code: 'custom', message: `key ${input.key} takes no unit`, path: ['unit'] });
  }
}).transform((input) => ({ ...input, unit: canonicalSpecUnit(input.key, input.unit) }));
export type CanonicalSpecInput = z.output<typeof CanonicalSpecInput>;

/**
 * Coordinates are the search key and never reach the assistant. The host sends
 * the place names (state, city, neighborhood); they are one group that inherits
 * together from the parent when the property has none. The address is one free
 * text (tower, floor and interior go inside it) and is private by default: a
 * private address never reaches the assistant. A null value clears the stored
 * one; an omitted key keeps it.
 */
export const PropertyLocation = z.object({
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  state: z.string().trim().min(1).max(120).nullable().optional(),
  city: z.string().trim().min(1).max(120).nullable().optional(),
  neighborhood: z.string().trim().min(1).max(120).nullable().optional(),
  address: z.string().trim().min(1).max(500).nullable().optional(),
  address_private: z.boolean().optional(),
}).superRefine((location, ctx) => {
  if ((location.latitude == null) !== (location.longitude == null)) {
    ctx.addIssue({ code: 'custom', message: 'latitude and longitude must both be present or both absent', path: ['latitude'] });
  }
});
export type PropertyLocation = z.infer<typeof PropertyLocation>;

export const DELIVERY_STAGES = ['ready', 'under_construction', 'presale'] as const;
export const DELIVERY_DATE_PRECISIONS = ['day', 'month', 'quarter', 'year'] as const;
export type DeliveryDatePrecision = (typeof DELIVERY_DATE_PRECISIONS)[number];
export const DELIVERY_FINISHES = ['shell', 'grey_shell', 'white_shell', 'finished'] as const;

/** ISO date of the last day of the date's period; `day` returns the date itself. */
export function deliveryPeriodEnd(date: string, precision: DeliveryDatePrecision): string {
  if (precision === 'day') return date;
  const [year, month] = date.split('-').map(Number) as [number, number];
  const endMonth = precision === 'year' ? 12 : precision === 'quarter' ? Math.ceil(month / 3) * 3 : month;
  const lastDay = new Date(Date.UTC(year, endMonth, 0)).getUTCDate();
  return `${date.slice(0, 4)}-${String(endMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
}

/** Palabras ordinales de trimestre en español: 1er, 2do, 3er, 4to. */
const ES_QUARTER_ORDINALS = ['1er', '2do', '3er', '4to'];

/** Etiqueta lista para el modelo según precisión ("15 de marzo de 2027",
  * "marzo de 2027", "3er trimestre de 2027", "2027"; en: "March 2027",
  * "Q3 2027"). La fecha se construye con Date.UTC para que el host fuera de UTC
  * no la recorra un día. */
export function deliveryDateLabel(date: string, precision: DeliveryDatePrecision, locale: VocabularyLocale): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  if (precision === 'year') return String(year);
  if (precision === 'quarter') {
    const quarter = Math.ceil(month / 3);
    return locale.startsWith('es')
      ? `${ES_QUARTER_ORDINALS[quarter - 1]} trimestre de ${year}`
      : `Q${quarter} ${year}`;
  }
  // setUTCFullYear: Date.UTC remaps years 0-99 to 1900-1999
  const moment = new Date(0);
  moment.setUTCFullYear(year, month - 1, day);
  return new Intl.DateTimeFormat(locale, precision === 'month'
    ? { month: 'long', year: 'numeric', timeZone: 'UTC' }
    : { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' },
  ).format(moment);
}

/** The stored date is the first day of its period: month day 01, quarter Jan/Apr/Jul/Oct 01, year Jan 01. */
function isPeriodStart(date: string, precision: DeliveryDatePrecision): boolean {
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  if (precision === 'month') return day === 1;
  if (precision === 'quarter') return day === 1 && month % 3 === 1;
  return month === 1 && day === 1;
}

export const PropertyDelivery = z.object({
  stage: z.enum(DELIVERY_STAGES),
  date: z.iso.date().optional(),
  date_precision: z.enum(DELIVERY_DATE_PRECISIONS).optional(),
  finish: z.enum(DELIVERY_FINISHES).optional(),
}).superRefine((delivery, ctx) => {
  if (delivery.date_precision !== undefined && delivery.date === undefined) {
    ctx.addIssue({ code: 'custom', message: 'date_precision requires a date', path: ['date_precision'] });
  }
  if (delivery.date !== undefined && delivery.date_precision !== undefined
    && delivery.date_precision !== 'day' && !isPeriodStart(delivery.date, delivery.date_precision)) {
    ctx.addIssue({
      code: 'custom',
      message: `date must be the first day of its ${delivery.date_precision}`,
      path: ['date'],
    });
  }
}).transform((delivery) => ({
  ...delivery,
  // A date without an explicit precision is a day-level promise.
  date_precision: delivery.date !== undefined ? delivery.date_precision ?? 'day' : delivery.date_precision,
}));
export type PropertyDelivery = z.infer<typeof PropertyDelivery>;

export const PropertyDescription = z.string().trim().max(10_000);

/** A project groups root properties; it carries no location, specs, amenities, operations or delivery. */
export const ProjectFields = z.object({
  name: z.string().trim().min(1).max(200),
  description: PropertyDescription.optional(),
  developer_name: z.string().trim().max(200).optional(),
});
export type ProjectFields = z.infer<typeof ProjectFields>;

export const PRICE_BASES = ['total', 'per_m2'] as const;
export const RENTAL_PERIODS = ['month', 'week', 'night'] as const;
export const RENTAL_INCLUDES = ['water', 'electricity', 'gas', 'internet', 'maintenance'] as const;
export const SALE_FINANCING = ['cash', 'bank_loan', 'infonavit', 'fovissste', 'developer'] as const;

export const CanonicalOperation = z.object({
  type: OperationType,
  // absent when price_on_request: the price is a number or a request, never both
  price: z.number().min(0).max(1_000_000_000).optional(),
  price_on_request: z.boolean().default(false),
  currency: z.string().trim().length(3).toUpperCase(),
  price_basis: z.enum(PRICE_BASES).default('total'),
  rental_period: z.enum(RENTAL_PERIODS).optional(),
  includes: z.array(z.enum(RENTAL_INCLUDES)).max(RENTAL_INCLUDES.length).optional(),
  financing: z.array(z.enum(SALE_FINANCING)).max(SALE_FINANCING.length).optional(),
  terms: z.string().trim().max(200).optional(),
}).refine(
  (operation) => operation.price_on_request || operation.price !== undefined,
  { message: 'price is required unless price_on_request', path: ['price'] },
).refine(
  (operation) => !operation.price_on_request || operation.price === undefined,
  { message: 'price_on_request excludes price', path: ['price_on_request'] },
).refine(
  (operation) => operation.type === 'rental' || operation.rental_period === undefined,
  { message: 'rental_period is only allowed on a rental', path: ['rental_period'] },
).refine(
  (operation) => operation.type === 'rental' || operation.includes === undefined,
  { message: 'includes is only allowed on a rental', path: ['includes'] },
).refine(
  (operation) => operation.type === 'sale' || operation.financing === undefined,
  { message: 'financing is only allowed on a sale', path: ['financing'] },
).refine(
  (operation) => operation.includes === undefined || new Set(operation.includes).size === operation.includes.length,
  { message: 'includes must not repeat items', path: ['includes'] },
).refine(
  (operation) => operation.financing === undefined || new Set(operation.financing).size === operation.financing.length,
  { message: 'financing must not repeat items', path: ['financing'] },
);
export type CanonicalOperation = z.infer<typeof CanonicalOperation>;

export const CHARGE_KINDS = ['maintenance_fee', 'property_tax', 'deposit', 'agency_fee'] as const;
export const CHARGE_PERIODS = ['once', 'month', 'quarter', 'year'] as const;

export const CanonicalCharge = z.object({
  kind: z.enum(CHARGE_KINDS),
  // 2 decimals: a replay must match the stored numeric(14,2)
  amount: z.number().min(0).max(1_000_000_000).transform((v) => Math.round(v * 100) / 100),
  currency: z.string().trim().length(3).toUpperCase(),
  period: z.enum(CHARGE_PERIODS),
  // absent = applies to any offer
  operation: OperationType.optional(),
});
export type CanonicalCharge = z.infer<typeof CanonicalCharge>;

export const PropertyFinancials = z.object({
  // omitted = keep the stored operations; an explicit [] clears them
  operations: z.array(CanonicalOperation).max(4).optional(),
  charges: z.array(CanonicalCharge).max(10).optional(),
}).refine(
  (financials) => new Set(
    (financials.charges ?? []).map((charge) => `${charge.kind}/${charge.operation ?? 'any'}`),
  ).size === (financials.charges ?? []).length,
  { message: 'charges must be unique by kind and operation', path: ['charges'] },
).refine(
  (financials) => new Set((financials.operations ?? []).map(
    (operation) => operation.type === 'rental' ? `rental/${operation.rental_period ?? 'month'}` : operation.type,
  )).size === (financials.operations ?? []).length,
  { message: 'operations must be unique by type and rental period', path: ['operations'] },
);
export type PropertyFinancials = z.infer<typeof PropertyFinancials>;
