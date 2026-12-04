import { z } from 'zod';

export const csvMapping = z.object({
  name: z.string().optional(),
  first_name: z.string().optional(),
  last_name: z.string().optional(),
  phones: z.array(z.string()).default([]),
  emails: z.array(z.string()).default([]),
  attributes: z.array(z.string()).default([]),
}).refine(
  (mapping) => mapping.phones.length > 0 || mapping.emails.length > 0,
  { message: 'at least one phone or email header is required' },
);

export type CsvMapping = z.infer<typeof csvMapping>;

export const leadImportCsv = {
  name: 'lead.import_csv',
  input: z.object({
    csv: z.string().min(1).max(5_000_000),
    mapping: csvMapping,
  }),
  output: z.object({
    rows: z.number().int().min(0),
    accepted: z.number().int().min(0),
    duplicates: z.number().int().min(0),
  }),
} as const;
