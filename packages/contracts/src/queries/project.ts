import { z } from 'zod';
import { Metadata } from '../common.ts';

const ProjectReadFields = z.object({
  id: z.uuid(),
  name: z.string(),
  description: z.string().nullable(),
  developer_name: z.string().nullable(),
  ref_source: z.string().nullable(),
  ref_id: z.string().nullable(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});

export const projectGet = {
  name: 'project.get',
  description: 'Call to inspect one Project and how many properties belong to it. Metadata is omitted unless requested; a project outside the account is not found.',
  input: z.object({
    project_id: z.uuid(),
    include_metadata: z.boolean().optional(),
  }),
  output: ProjectReadFields.extend({
    metadata: Metadata.optional(),
    member_count: z.number().int().min(0),
  }),
} as const;

export const projectList = {
  name: 'project.list',
  description: 'Call to browse the account\'s Projects newest-updated first. Includes metadata only when requested; pass the returned cursor to fetch the next page.',
  input: z.object({
    include_metadata: z.boolean().optional(),
    cursor: z.string().max(1000).optional(),
    limit: z.number().int().min(1).max(100).default(50),
  }),
  output: z.object({
    items: z.array(ProjectReadFields.extend({ metadata: Metadata.optional() })),
    next_cursor: z.string().nullable(),
  }),
} as const;
