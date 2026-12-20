import { z } from 'zod';
import { Metadata, MetadataEntity, MetadataPatch } from '../common.ts';

export const metadataSet = {
  name: 'metadata.set',
  description: 'Call to attach host-owned JSON to a lead, property, project, activity, message or account. The patch merges into existing metadata, and the value is stored and returned without being interpreted.',
  input: z.object({
    entity: MetadataEntity,
    id: z.uuid(),
    metadata: MetadataPatch,
  }),
  output: z.object({ id: z.uuid(), metadata: Metadata }),
} as const;
