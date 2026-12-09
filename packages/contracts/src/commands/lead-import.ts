import { z } from 'zod';

export const leadCsvMapping = z.object({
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

/** Legacy `lead.import_csv` payload shape; only stored inbound records still carry it. */
export type LeadCsvMapping = z.infer<typeof leadCsvMapping>;
