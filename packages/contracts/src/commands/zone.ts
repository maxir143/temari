import { z } from 'zod';
import { MetadataPatch, RefId, RefSource, withRefPair } from '../common.ts';

/** One place selector in a zone; every given key must match the property's effective place. */
export const ZoneMember = z.object({
  state: z.string().trim().min(1).max(120).optional(),
  city: z.string().trim().min(1).max(120).optional(),
  neighborhood: z.string().trim().min(1).max(120).optional(),
}).strict().refine(
  (member) => member.state !== undefined || member.city !== undefined || member.neighborhood !== undefined,
  { message: 'at least one place key is required' },
);
export type ZoneMember = z.infer<typeof ZoneMember>;

export const zoneUpsert = {
  name: 'zone.upsert',
  description: 'Call to define or edit a zone: a place alias or group of places the assistant resolves in search. A matching id or ref updates it, supplied aliases and members replace the old lists, and a folded name or alias belongs to one zone only.',
  input: withRefPair(z.object({
    // No id and no ref = create; name and members are required on create.
    zone_id: z.uuid().optional(),
    ref_source: RefSource.optional(),
    ref_id: RefId.optional(),
    name: z.string().trim().min(1).max(80).optional(),
    aliases: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
    members: z.array(ZoneMember).min(1).max(100).optional(),
    metadata: MetadataPatch.optional(),
  })),
  output: z.object({
    zone_id: z.uuid(),
    created: z.boolean(),
    updated: z.boolean(),
  }),
} as const;

export const zoneDelete = {
  name: 'zone.delete',
  description: 'Call to remove a zone by id or host ref. A zone that does not exist in the account is not found; deleting never touches properties.',
  input: withRefPair(z.object({
    zone_id: z.uuid().optional(),
    ref_source: RefSource.optional(),
    ref_id: RefId.optional(),
  })).refine(
    (value) => value.zone_id !== undefined || value.ref_id !== undefined,
    { message: 'zone_id or ref is required', path: ['zone_id'] },
  ),
  output: z.object({ deleted: z.literal(true) }),
} as const;
