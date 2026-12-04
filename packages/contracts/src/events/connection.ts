import { z } from 'zod';

export const connectionMetaPageLinkedV1 = {
  type: 'temari.connection.meta_page_linked.v1',
  data: z.object({
    connection_id: z.uuid(),
    page_id: z.string().trim().min(1).max(200),
  }),
  internal: true,
} as const;
