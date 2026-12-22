import { z } from 'zod';
import { Metadata } from '../common.ts';
import { ZoneMember } from '../commands/zone.ts';

const ZoneReadFields = z.object({
  id: z.uuid(),
  name: z.string(),
  aliases: z.array(z.string()),
  members: z.array(ZoneMember),
  ref_source: z.string().nullable(),
  ref_id: z.string().nullable(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});

export const zoneList = {
  name: 'zone.list',
  description: 'Call to browse the account\'s zones ordered by name, each with how many active properties it covers. Includes metadata only when requested; pass the returned cursor to fetch the next page.',
  input: z.object({
    include_metadata: z.boolean().optional(),
    cursor: z.string().max(1000).optional(),
    limit: z.number().int().min(1).max(100).default(50),
  }),
  output: z.object({
    items: z.array(ZoneReadFields.extend({
      metadata: Metadata.optional(),
      active_properties: z.number().int().min(0),
    })),
    next_cursor: z.string().nullable(),
  }),
} as const;
