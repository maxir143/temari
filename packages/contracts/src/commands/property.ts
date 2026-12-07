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

export const PropertyOperationInput = z.object({
  type: OperationType,
  price: z.number().min(0).max(1_000_000_000),
  currency: z.string().trim().length(3).toUpperCase(),
  terms: z.string().trim().max(200).optional(),
});

export const PropertySpecInput = z.object({
  scope: SpecScope,
  key: z.string().trim().min(1).max(60),
  value_text: z.string().trim().max(500).optional(),
  value_number: z.number().optional(),
  unit: z.string().trim().max(20).optional(),
}).refine(
  (value) => (value.value_text === undefined) !== (value.value_number === undefined),
  { message: 'exactly one of value_text or value_number is required' },
);

export const propertyUpsert = {
  name: 'property.upsert',
  input: z.object({
    // One of property_id or external is required. External writes dedupe first.
    property_id: z.uuid().optional(),
    external: z.object({
      source: PropertySource,
      external_id: z.string().trim().min(1).max(200),
      observed_at: z.iso.datetime().optional(),
      payload_hash: z.string().max(64).optional(),
      metadata: PropertyMetadata.optional(),
    }).optional(),
    parent_id: z.uuid().nullable().optional(),
    kind: PropertyKind,
    subtype: z.string().trim().max(60).nullable().optional(),
    name: z.string().trim().min(1).max(200),
    // Absent means "keep the stored status"; creation still defaults to draft.
    status: PropertyStatus.optional(),
    latitude: z.number().min(-90).max(90).nullable().optional(),
    longitude: z.number().min(-180).max(180).nullable().optional(),
    location_labels: PropertyLabels.optional(),
    operations: z.array(PropertyOperationInput).max(4).optional(),
    specs: z.array(PropertySpecInput).max(100).optional(),
  }).refine(
    (value) => Boolean(value.property_id || value.external),
    { message: 'property_id or external is required', path: ['external'] },
  ).refine(
    (value) => !value.operations || new Set(value.operations.map((op) => op.type)).size === value.operations.length,
    { message: 'operations must have unique types', path: ['operations'] },
  ).refine(
    (value) => !value.specs || new Set(value.specs.map((spec) => `${spec.scope}:${spec.key}`)).size === value.specs.length,
    { message: 'specs must have unique scope and key', path: ['specs'] },
  ),
  output: z.object({
    property_id: z.uuid(),
    created: z.boolean(),
    updated: z.boolean(),
    operations_written: z.number().int().min(0),
    specs_written: z.number().int().min(0),
  }),
} as const;

export const propertyMerge = {
  name: 'property.merge',
  input: z.object({
    property_id: z.uuid(),
    source_property_id: z.uuid(),
  }).refine(
    (value) => value.property_id !== value.source_property_id,
    { message: 'cannot merge a property into itself', path: ['source_property_id'] },
  ),
  output: z.object({
    property_id: z.uuid(),
    archived_property_id: z.uuid(),
    moved_refs: z.number().int().min(0),
  }),
} as const;
