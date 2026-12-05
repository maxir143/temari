import { z } from 'zod';
import { PropertySource } from '../common.ts';

export const propertyIngestedV1 = {
  type: 'temari.property.ingested.v1',
  data: z.object({
    property_id: z.uuid(),
    source: PropertySource,
    external_id: z.string().max(200),
  }),
} as const;

export const propertyUpdatedV1 = {
  type: 'temari.property.updated.v1',
  data: z.object({
    property_id: z.uuid(),
    fields: z.array(z.string().max(40)).max(20),
  }),
} as const;

export const propertyMergedV1 = {
  type: 'temari.property.merged.v1',
  data: z.object({
    property_id: z.uuid(),
    merged_property_id: z.uuid(),
  }),
} as const;
