import { z } from 'zod';
import { Metadata, MetadataEntity } from '../common.ts';

export const metadataGet = {
  name: 'metadata.get',
  input: z.object({ entity: MetadataEntity, id: z.uuid() }),
  output: z.object({ id: z.uuid(), metadata: Metadata }),
} as const;
