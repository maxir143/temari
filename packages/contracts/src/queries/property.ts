import { z } from 'zod';
import {
  OperationType,
  PropertySource,
  PropertyStatus,
  PropertyMetadata,
  SpecScope,
} from '../common.ts';
import {
  DELIVERY_DATE_PRECISIONS,
  DELIVERY_FINISHES,
  DELIVERY_STAGES,
  LOCATION_PRECISIONS,
  PRICE_BASES,
  PropertyKind,
  PropertyUse,
  RENTAL_PERIODS,
  SALE_FINANCING,
} from '../property-shape.ts';

/** Read shape of a stored property row. Place names are absent: they derive from coordinates at read. */
export const PropertyFields = z.object({
  id: z.uuid(),
  parent_id: z.uuid().nullable(),
  project_id: z.uuid().nullable(),
  kind: PropertyKind,
  use: PropertyUse.nullable(),
  subtype: z.string().nullable(),
  name: z.string(),
  description: z.string().nullable(),
  status: PropertyStatus,
  location: z.object({
    latitude: z.number().nullable(),
    longitude: z.number().nullable(),
    precision: z.enum(LOCATION_PRECISIONS).nullable(),
    address_public: z.string().nullable(),
    address_private: z.string().nullable(),
    reveal_private_address: z.boolean(),
  }),
  placement: z.object({
    floor: z.number().nullable(),
    tower: z.string().nullable(),
  }),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});

export const propertyGet = {
  name: 'property.get',
  input: z.object({ property_id: z.uuid() }),
  output: PropertyFields.extend({
    location_inherited: z.boolean(),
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
        price: z.number(),
        currency: z.string(),
        price_basis: z.enum(PRICE_BASES),
        rental_period: z.enum(RENTAL_PERIODS).nullable(),
        includes: z.array(z.string()),
        financing: z.array(z.string()),
        terms: z.string().nullable(),
      })),
    }),
    specs: z.array(z.object({
      scope: SpecScope,
      key: z.string(),
      value: z.union([z.number(), z.string(), z.boolean()]),
      unit: z.string().nullable(),
      inherited: z.boolean(),
    })),
    external_refs: z.array(z.object({
      source: PropertySource,
      external_id: z.string(),
      observed_at: z.iso.datetime().nullable(),
      metadata: PropertyMetadata,
    })),
  }),
} as const;

export const propertyList = {
  name: 'property.list',
  input: z.object({
    kind: PropertyKind.optional(),
    use: PropertyUse.optional(),
    subtype: z.string().max(60).optional(),
    project_id: z.uuid().optional(),
    status: PropertyStatus.optional(),
    source: PropertySource.optional(),
    cursor: z.string().max(1000).optional(),
    limit: z.number().int().min(1).max(100).default(50),
  }),
  output: z.object({
    items: z.array(PropertyFields.extend({
      sources: z.array(PropertySource),
    })),
    next_cursor: z.string().nullable(),
  }),
} as const;
