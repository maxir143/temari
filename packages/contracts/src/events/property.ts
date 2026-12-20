import { z } from 'zod';

export const propertyIngestedV1 = {
  type: 'temari.property.ingested.v1',
  label: 'Propiedad ingestada',
  group: 'Propiedades',
  data: z.object({
    property_id: z.uuid(),
    ref_source: z.string().nullable(),
    ref_id: z.string().nullable(),
  }),
} as const;

export const propertyUpdatedV1 = {
  type: 'temari.property.updated.v1',
  label: 'Propiedad actualizada',
  group: 'Propiedades',
  data: z.object({
    property_id: z.uuid(),
    ref_source: z.string().nullable(),
    ref_id: z.string().nullable(),
    fields: z.array(z.string().max(40)).max(20),
  }),
} as const;

