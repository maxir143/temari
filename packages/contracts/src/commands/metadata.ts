import { z } from 'zod';
import { Metadata, MetadataEntity, MetadataPatch } from '../common.ts';

export const metadataSet = {
  name: 'metadata.set',
  input: z.object({
    entity: MetadataEntity,
    id: z.uuid(),
    metadata: MetadataPatch,
  }),
  output: z.object({ id: z.uuid(), metadata: Metadata }),
} as const;
