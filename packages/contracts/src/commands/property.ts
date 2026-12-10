import { z } from 'zod';
import {
  PropertySource,
  PropertyStatus,
  PropertyMetadata,
} from '../common.ts';
import {
  CanonicalSpecInput,
  PropertyDelivery,
  PropertyDescription,
  PropertyFinancials,
  PropertyKind,
  PropertyLocation,
  PropertyPlacement,
  PropertyUse,
  subtypeAllowed,
} from '../property-shape.ts';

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
    project_id: z.uuid().nullable().optional(),
    kind: PropertyKind,
    use: PropertyUse.nullable().optional(),
    // Free-form label, but restricted to the closed subtype list of the given kind.
    subtype: z.string().trim().max(60).nullable().optional(),
    name: z.string().trim().min(1).max(200),
    description: PropertyDescription.nullable().optional(),
    // Absent means "keep the stored status"; creation still defaults to draft.
    status: PropertyStatus.optional(),
    location: PropertyLocation.optional(),
    placement: PropertyPlacement.optional(),
    delivery: PropertyDelivery.nullable().optional(),
    financials: PropertyFinancials.optional(),
    specs: z.array(CanonicalSpecInput).max(100).optional(),
  }).refine(
    (value) => Boolean(value.property_id || value.external),
    { message: 'property_id or external is required', path: ['external'] },
  ).superRefine(
    (value, ctx) => {
      if (value.subtype !== undefined && value.subtype !== null && !subtypeAllowed(value.kind, value.subtype)) {
        ctx.addIssue({
          code: 'custom',
          message: `subtype ${value.subtype} is not allowed for kind ${value.kind}`,
          path: ['subtype'],
        });
      }
    },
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
