import { z } from 'zod';
import { Metadata, MetadataEntity } from '../common.ts';

export const metadataGet = {
  name: 'metadata.get',
  description: 'Call to read host-owned JSON on a lead, property, project, activity, message or account. Metadata is returned as stored and never interpreted; the caller can read its own account row only.',
  input: z.object({ entity: MetadataEntity, id: z.uuid() }),
  output: z.object({ id: z.uuid(), metadata: Metadata }),
} as const;
