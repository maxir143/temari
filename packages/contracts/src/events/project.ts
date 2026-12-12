import { z } from 'zod';

export const projectCreatedV1 = {
  type: 'temari.project.created.v1',
  label: 'Proyecto creado',
  group: 'Proyectos',
  data: z.object({
    project_id: z.uuid(),
  }),
} as const;

export const projectUpdatedV1 = {
  type: 'temari.project.updated.v1',
  label: 'Proyecto actualizado',
  group: 'Proyectos',
  data: z.object({
    project_id: z.uuid(),
    fields: z.array(z.string().max(40)).max(20),
  }),
} as const;
