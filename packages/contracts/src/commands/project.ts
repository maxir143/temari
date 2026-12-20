import { z } from 'zod';
import { MetadataPatch, RefId, RefSource, withRefPair } from '../common.ts';
import { ProjectFields } from '../property-shape.ts';

export const projectUpsert = {
  name: 'project.upsert',
  description: 'Call when a commercial umbrella over root properties needs to be recorded or refreshed. A matching id or ref updates the same project, patching fields and merging metadata; a ref belongs to one project only.',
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
