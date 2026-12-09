import { z } from 'zod';

/** The worker's per-file load job: one bounded batch run, re-emitted while rows remain. */
export const csvFileLoadV1 = {
  type: 'temari.csv.file_load.v1',
  data: z.object({ file_id: z.uuid() }),
  internal: true,
} as const;
