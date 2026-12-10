import { z } from 'zod';

const ProjectReadFields = z.object({
  id: z.uuid(),
  name: z.string(),
  description: z.string().nullable(),
  developer_name: z.string().nullable(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});

export const projectGet = {
  name: 'project.get',
  input: z.object({ project_id: z.uuid() }),
  output: ProjectReadFields.extend({
    member_count: z.number().int().min(0),
  }),
} as const;

export const projectList = {
  name: 'project.list',
  input: z.object({
    cursor: z.string().max(1000).optional(),
    limit: z.number().int().min(1).max(100).default(50),
  }),
  output: z.object({
    items: z.array(ProjectReadFields),
    next_cursor: z.string().nullable(),
  }),
} as const;
