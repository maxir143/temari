import { z } from 'zod';
import { CsvTarget, csvMapping } from '../commands/csv.ts';

export const csvMappingList = {
  name: 'csv_mapping.list',
  description: 'Call to find a saved CSV mapping before testing or loading a file. Pass target to narrow the list; templates come back ordered by name.',
  input: z.object({ target: CsvTarget.optional() }),
  output: z.object({
    items: z.array(z.object({
      id: z.uuid(),
      target: CsvTarget,
      name: z.string(),
      mapping: csvMapping,
      columns_hash: z.string().nullable(),
      proven: z.boolean(),
      created_at: z.iso.datetime(),
      updated_at: z.iso.datetime(),
    })),
  }),
} as const;
