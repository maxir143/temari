import { z } from 'zod';
import { Metadata, OperationType, PropertyTag, RefSource, SpecScope } from '../common.ts';
import { MediaLink, MediaLinkBrief } from '../message.ts';
import {
  CHARGE_KINDS,
  CHARGE_PERIODS,
  DELIVERY_DATE_PRECISIONS,
  DELIVERY_FINISHES,
  DELIVERY_STAGES,
  PRICE_BASES,
  PropertyKind,
  PropertyUse,
  RENTAL_PERIODS,
  SALE_FINANCING,
} from '../property-shape.ts';

/** Aggregate offer for a container (development or building): unit counts and the entry prices. */
export const Rollup = z.object({
  units_total: z.int(),
  units_available: z.int(),
  from_prices: z.array(z.object({
    type: OperationType,
    rental_period: z.enum(RENTAL_PERIODS).nullable(),
    price: z.number(),
    currency: z.string(),
    price_basis: z.enum(PRICE_BASES),
  })),
});

/** Search-result card: the fields a buyer-facing surface needs, nothing more. Labels come from the account vocabulary; a missing label falls back to the key. */
export const PropertyCard = z.object({
  id: z.uuid(),
  name: z.string(),
  kind: PropertyKind,
  kind_label: z.string(),
  subtype: z.string().nullable(),
  subtype_label: z.string().nullable(),
  use: PropertyUse.nullable(),
  use_label: z.string().nullable(),
  address: z.string().nullable(),
  place: z.object({
    state: z.string().nullable(),
    city: z.string().nullable(),
    neighborhood: z.string().nullable(),
  }),
  delivery_stage: z.enum(DELIVERY_STAGES).nullable(),
  delivery_stage_label: z.string().nullable(),
  operations: z.array(z.object({
    type: OperationType,
    type_label: z.string(),
    price: z.number().nullable(),
    price_on_request: z.boolean(),
    price_label: z.string().nullable(),
    currency: z.string(),
    price_basis: z.enum(PRICE_BASES),
    rental_period: z.enum(RENTAL_PERIODS).nullable(),
    rental_period_label: z.string().nullable(),
  })),
  specs: z.object({
    bedrooms: z.number().nullable(),
    bathrooms: z.number().nullable(),
    built_area: z.number().nullable(),
    lot_area: z.number().nullable(),
  }),
  rollup: Rollup.nullable(),
  media_count: z.int().min(0),
});

/** Read shape of a stored property row. Place names come from the host; property.list returns the stored ones. */
export const PropertyFields = z.object({
  id: z.uuid(),
  parent_id: z.uuid().nullable(),
  project_id: z.uuid().nullable(),
  kind: PropertyKind,
  use: PropertyUse.nullable(),
  subtype: z.string().nullable(),
  name: z.string(),
  description: z.string().nullable(),
  active: z.boolean(),
  ref_source: z.string().nullable(),
  ref_id: z.string().nullable(),
  location: z.object({
    latitude: z.number().nullable(),
    longitude: z.number().nullable(),
    state: z.string().nullable(),
    city: z.string().nullable(),
    neighborhood: z.string().nullable(),
    address: z.string().nullable(),
    address_private: z.boolean(),
  }),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});

export const propertyGet = {
  name: 'property.get',
  description: 'Call to inspect one stored Property with its financials, specs and delivery. Inherited values are marked and metadata is optional; a container\'s rollup counts all direct children but prices only active ones.',
  input: z.object({
    property_id: z.uuid(),
    include_metadata: z.boolean().optional(),
  }),
  output: PropertyFields.extend({
    metadata: Metadata.optional(),
    tags: z.array(PropertyTag),
    media: z.array(MediaLink).max(50),
    rollup: Rollup.nullable(),
    location_inherited: z.boolean(),
    places_inherited: z.boolean(),
    delivery: z.object({
      stage: z.enum(DELIVERY_STAGES),
      date: z.string().nullable(),
      date_precision: z.enum(DELIVERY_DATE_PRECISIONS).nullable(),
      finish: z.enum(DELIVERY_FINISHES).nullable(),
      inherited: z.boolean(),
    }).nullable(),
    financials: z.object({
      operations: z.array(z.object({
        type: OperationType,
        price: z.number().nullable(),
        price_on_request: z.boolean(),
        currency: z.string(),
        price_basis: z.enum(PRICE_BASES),
        rental_period: z.enum(RENTAL_PERIODS).nullable(),
        includes: z.array(z.string()),
        financing: z.array(z.string()),
        terms: z.string().nullable(),
      })),
      charges: z.array(z.object({
        kind: z.enum(CHARGE_KINDS),
        amount: z.number(),
        currency: z.string(),
        period: z.enum(CHARGE_PERIODS),
        operation: OperationType.nullable(),
      })),
    }),
    specs: z.array(z.object({
      scope: SpecScope,
      key: z.string(),
      value: z.union([z.number(), z.string(), z.boolean()]),
      unit: z.string().nullable(),
      inherited: z.boolean(),
    })),
  }),
} as const;

/** Full labeled property detail the assistant reads: privacy applied, no metadata,
  * external refs, coordinates, active flag, timestamps or parent/project ids. */
export const propertyBrief = {
  name: 'property.brief',
  description: 'Call when answering a lead about a specific property. Returns labeled detail with privacy applied: private addresses are hidden and coordinates absent; inactive properties are not found.',
  input: z.object({ property_id: z.uuid() }),
  output: z.object({
    id: z.uuid(),
    name: z.string(),
    kind: PropertyKind,
    kind_label: z.string(),
    subtype: z.string().nullable(),
    subtype_label: z.string().nullable(),
    use: PropertyUse.nullable(),
    use_label: z.string().nullable(),
    description: z.string().nullable(),
    address: z.string().nullable(),
    place: z.object({
      state: z.string().nullable(),
      city: z.string().nullable(),
      neighborhood: z.string().nullable(),
    }),
    delivery: z.object({
      stage: z.enum(DELIVERY_STAGES),
      stage_label: z.string(),
      date: z.string().nullable(),
      date_precision: z.enum(DELIVERY_DATE_PRECISIONS).nullable(),
      date_label: z.string().nullable(),
      finish: z.enum(DELIVERY_FINISHES).nullable(),
      finish_label: z.string().nullable(),
    }).nullable(),
    operations: z.array(z.object({
      type: OperationType,
      type_label: z.string(),
      price: z.number().nullable(),
      price_on_request: z.boolean(),
      price_label: z.string().nullable(),
      currency: z.string(),
      price_basis: z.enum(PRICE_BASES),
      rental_period: z.enum(RENTAL_PERIODS).nullable(),
      rental_period_label: z.string().nullable(),
      includes: z.array(z.string()),
      financing: z.array(z.string()),
      terms: z.string().nullable(),
    })),
    charges: z.array(z.object({
      kind: z.enum(CHARGE_KINDS),
      kind_label: z.string(),
      amount: z.number(),
      currency: z.string(),
      period: z.enum(CHARGE_PERIODS),
      period_label: z.string(),
      operation: OperationType.nullable(),
    })),
    specs: z.array(z.object({
      key: z.string(),
      label: z.string(),
      value: z.union([z.number(), z.string(), z.boolean()]),
      unit: z.string().nullable(),
      inherited: z.boolean(),
    })),
    media: z.array(MediaLinkBrief).max(10),
    rollup: Rollup.nullable(),
  }),
} as const;

/** How one `locations` text resolved: exact zone/place/label, fuzzy match, or none with suggestions. */
export const LocationMatch = z.object({
  text: z.string(),
  matched: z.enum(['zone', 'state', 'city', 'neighborhood', 'none']),
  names: z.array(z.string()),
  suggestions: z.array(z.string()).max(3),
});
export type LocationMatch = z.infer<typeof LocationMatch>;

export const propertySearch = {
  name: 'property.search',
  description: 'Call to find active inventory to show a buyer. `locations` resolves zone names, aliases, place names or labels with OR and reports what matched; private addresses stay hidden. `name` filters names ignoring case/accent; see `name_match`.',
  input: z.object({
    operation: OperationType.optional(),
    rental_period: z.enum(RENTAL_PERIODS).optional(),
    kind: PropertyKind.optional(),
    subtype: z.string().max(60).optional(),
    use: PropertyUse.optional(),
    bedrooms_min: z.int().min(0).max(20).optional(),
    price_min: z.number().min(0).optional(),
    price_max: z.number().min(0).optional(),
    currency: z.string().length(3).transform((currency) => currency.toUpperCase()).optional(),
    project_id: z.uuid().optional(),
    locations: z.array(z.string().trim().min(1).max(120)).min(1).max(5).optional(),
    name: z.string().trim().min(1).max(120).optional(),
    limit: z.int().min(1).max(10).default(5),
  }).refine(
    (value) => value.price_min === undefined || value.price_max === undefined || value.price_min <= value.price_max,
    { message: 'price_min must be <= price_max', path: ['price_min'] },
  ),
  output: z.object({
    items: z.array(PropertyCard),
    locations: z.array(LocationMatch).optional(),
    name_match: z.enum(['exact', 'similar', 'none']).optional(),
  }),
} as const;

export const propertyList = {
  name: 'property.list',
  description: 'Call to inventory the account\'s properties by kind, use, subtype, project, tag or active flag. Newest-updated first with a cursor; a container\'s rollup counts all direct children but prices only active ones.',
  input: z.object({
    kind: PropertyKind.optional(),
    use: PropertyUse.optional(),
    subtype: z.string().max(60).optional(),
    project_id: z.uuid().optional(),
    active: z.boolean().optional(),
    tag: PropertyTag.optional(),
    ref_source: RefSource.optional(),
    include_metadata: z.boolean().optional(),
    cursor: z.string().max(1000).optional(),
    limit: z.number().int().min(1).max(100).default(50),
  }),
  output: z.object({
    items: z.array(PropertyFields.extend({
      metadata: Metadata.optional(),
      tags: z.array(PropertyTag),
      rollup: Rollup.nullable(),
    })),
    next_cursor: z.string().nullable(),
  }),
} as const;
