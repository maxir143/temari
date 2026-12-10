import { z } from 'zod';
import { ProjectFields } from '../property-shape.ts';

export const projectUpsert = {
  name: 'project.upsert',
  input: ProjectFields.extend({
    // No id = create.
    project_id: z.uuid().optional(),
  }),
  output: z.object({
    project_id: z.uuid(),
    created: z.boolean(),
    updated: z.boolean(),
  }),
} as const;
