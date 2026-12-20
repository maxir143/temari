import { z } from 'zod';
import { Country, Email, FirstContact, OtpChannel, Scope } from '../common.ts';

export const accountMe = {
  name: 'account.me',
  input: z.object({}),
  output: z.object({
    account: z.object({
      id: z.uuid(),
      name: z.string(),
      country: Country,
      timezone: z.string(),
      otp_channel: OtpChannel,
      first_contact: FirstContact,
    }),
    // An API key is operated by its creator.
    user: z.object({ id: z.uuid(), email: Email }).nullable(),
    role: z.enum(['owner', 'admin', 'agent']).nullable(),
    scopes: z.array(Scope),
  }),
} as const;
