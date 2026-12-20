import { z } from 'zod';
import { LeadRefPolicy } from '../commands/account.ts';
import { Country, Email, FirstContact, Metadata, OtpChannel, Scope } from '../common.ts';

export const accountMe = {
  name: 'account.me',
  input: z.object({ include_metadata: z.boolean().optional() }),
  output: z.object({
    account: z.object({
      id: z.uuid(),
      name: z.string(),
      country: Country,
      timezone: z.string(),
      otp_channel: OtpChannel,
      first_contact: FirstContact,
      lead_ref_policy: LeadRefPolicy,
      ref_source: z.string().nullable(),
      ref_id: z.string().nullable(),
      metadata: Metadata.optional(),
    }),
    // An API key is operated by its creator.
    user: z.object({ id: z.uuid(), email: Email }).nullable(),
    role: z.enum(['owner', 'admin', 'agent']).nullable(),
    scopes: z.array(Scope),
  }),
} as const;
