import { z } from 'zod';
import { MetadataPatch, RefId, RefSource, withRefPair } from '../common.ts';
import { ProjectFields } from '../property-shape.ts';

export const projectUpsert = {
  name: 'project.upsert',
  input: withRefPair(ProjectFields.extend({
    // No id = create.
    project_id: z.uuid().optional(),
    ref_source: RefSource.optional(),
    ref_id: RefId.optional(),
    metadata: MetadataPatch.optional(),
  })),
  output: z.object({
    project_id: z.uuid(),
    created: z.boolean(),
    updated: z.boolean(),
  }),
} as const;
