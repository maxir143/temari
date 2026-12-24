import { z } from 'zod';
import { LeadRefPolicy } from '../commands/account.ts';
import { Country, Email, FirstContact, HumanReply, Metadata, Scope } from '../common.ts';

export const accountMe = {
  name: 'account.me',
  description: 'Call to read the Account settings and the caller\'s scopes. Pass include_metadata to receive the host-owned JSON; metadata is omitted by default.',
  input: z.object({ include_metadata: z.boolean().optional() }),
  output: z.object({
    account: z.object({
      id: z.uuid(),
      email: Email,
      name: z.string(),
      country: Country,
      timezone: z.string(),
      first_contact: FirstContact,
      human_reply: HumanReply,
      lead_ref_policy: LeadRefPolicy,
      visit_capacity: z.int(),
      ref_source: z.string().nullable(),
      ref_id: z.string().nullable(),
      metadata: Metadata.optional(),
    }),
    scopes: z.array(Scope),
  }),
} as const;
