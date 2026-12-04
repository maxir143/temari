import { csvMapping, leadIngest } from '@temari/contracts';
import { z } from 'zod';

type LeadInput = ReturnType<typeof leadIngest.input.parse>;
type Contact = LeadInput['contacts'][number];

const payloadSchema = z.object({
  row: z.record(z.string(), z.string()),
  mapping: csvMapping,
});

/** Map `{ row, mapping }` from a CSV inbound record to a lead.ingest input. */
export function csvMapper(payload: unknown): LeadInput {
  const { row, mapping } = payloadSchema.parse(payload);

  const fullName = (mapping.name && row[mapping.name])
    || [mapping.first_name, mapping.last_name]
      .filter((header): header is string => header !== undefined)
      .map((header) => row[header])
      .filter(Boolean)
      .join(' ');

  const contacts: Contact[] = [];
  for (const [headers, kind] of [
    [mapping.phones, 'phone'],
    [mapping.emails, 'email'],
  ] as const) {
    for (const header of headers) {
      const value = row[header];
      if (!value?.trim()) continue;
      contacts.push({ kind, value, label: header.toLowerCase() });
    }
  }
  if (contacts.length === 0) throw new Error('no phone or email');

  const attributes: Record<string, unknown> = {};
  for (const header of mapping.attributes) {
    if (Object.hasOwn(row, header)) attributes[header] = row[header];
  }

  return {
    ...(fullName ? { name: fullName } : {}),
    contacts,
    source: 'csv',
    attributes,
  };
}
