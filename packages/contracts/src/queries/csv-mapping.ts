import { z } from 'zod';
import { CsvTarget, csvMapping } from '../commands/csv.ts';

export const csvMappingList = {
  name: 'csv_mapping.list',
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
