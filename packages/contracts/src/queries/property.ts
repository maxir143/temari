import { z } from 'zod';
import {
  OperationType,
  PropertyKind,
  PropertyLabels,
  PropertyMetadata,
  PropertySource,
  PropertyStatus,
  SpecScope,
} from '../common.ts';

export const PropertyFields = z.object({
  id: z.uuid(),
  parent_id: z.uuid().nullable(),
  kind: PropertyKind,
  subtype: z.string().nullable(),
  name: z.string(),
  status: PropertyStatus,
  latitude: z.number().nullable(),
  longitude: z.number().nullable(),
  location_labels: PropertyLabels,
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});

export const propertyGet = {
  name: 'property.get',
  input: z.object({ property_id: z.uuid() }),
  output: PropertyFields.extend({
    operations: z.array(z.object({
      type: OperationType,
      price: z.number(),
      currency: z.string(),
      terms: z.string().nullable(),
    })),
    specs: z.array(z.object({
      scope: SpecScope,
      key: z.string(),
      value_text: z.string().nullable(),
      value_number: z.number().nullable(),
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
