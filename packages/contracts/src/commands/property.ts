import { z } from 'zod';
import { MetadataPatch, PropertyTag, RefId, RefSource, withRefPair } from '../common.ts';
import { MediaLink } from '../message.ts';
import {
  CanonicalSpecInput,
  PropertyDelivery,
  PropertyDescription,
  PropertyFinancials,
  PropertyKind,
  PropertyLocation,
  PropertyUse,
  subtypeAllowed,
} from '../property-shape.ts';

export const propertyUpsert = {
  name: 'property.upsert',
  description: 'Call to import or refresh one inventory row. A matching id or ref updates the same property; new rows start inactive with a private address, kind is immutable, and supplied operations, charges and specs replace the old ones.',
  input: withRefPair(z.object({
    // One of property_id or ref is required on update; neither is fine on create.
    property_id: z.uuid().optional(),
    ref_source: RefSource.optional(),
    ref_id: RefId.optional(),
    observed_at: z.iso.datetime().optional(),
    observed_scope: z.enum(['detail', 'lifecycle']).default('detail'),
    metadata: MetadataPatch.optional(),
    parent_id: z.uuid().nullable().optional(),
    project_id: z.uuid().nullable().optional(),
    kind: PropertyKind,
    use: PropertyUse.nullable().optional(),
    // Free-form label, but restricted to the closed subtype list of the given kind.
    subtype: z.string().trim().max(60).nullable().optional(),
    name: z.string().trim().min(1).max(200),
    description: PropertyDescription.nullable().optional(),
    // Omitted keeps the stored flag; a new property starts inactive.
    active: z.boolean().optional(),
    location: PropertyLocation.optional(),
    /** Omitted keeps the stored links; given replaces the whole list; [] clears it. */
    media: z.array(MediaLink).max(50).optional(),
    delivery: PropertyDelivery.nullable().optional(),
    financials: PropertyFinancials.optional(),
    specs: z.array(CanonicalSpecInput).max(100).optional(),
    /** Omitted keeps the stored tags; given replaces the whole list; [] clears it. */
    tags: z.array(PropertyTag).max(20)
      .refine((tags) => new Set(tags).size === tags.length, { message: 'tags must be unique' })
      .optional(),
  })).superRefine(
    (value, ctx) => {
      if (value.subtype !== undefined && value.subtype !== null && !subtypeAllowed(value.kind, value.subtype)) {
        ctx.addIssue({
          code: 'custom',
          message: `subtype ${value.subtype} is not allowed for kind ${value.kind}`,
          path: ['subtype'],
        });
      }
      if (value.media && new Set(value.media.map((link) => link.url)).size !== value.media.length) {
        ctx.addIssue({
          code: 'custom',
          message: 'media urls must be unique',
          path: ['media'],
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
    charges_written: z.number().int().min(0),
    specs_written: z.number().int().min(0),
  }),
} as const;

