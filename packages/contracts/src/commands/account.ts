import { z } from 'zod';
import { FirstContact, OtpChannel } from '../common.ts';

/** Per-account lead ref policy: `first` keeps the creating ref, `latest` takes the last ingest's. */
export const LeadRefPolicy = z.enum(['first', 'latest']);
export type LeadRefPolicy = z.infer<typeof LeadRefPolicy>;

/** Owner/admin only through the connections:write scope. */
export const accountOtpChannelSet = {
  name: 'account.otp_channel_set',
  input: z.object({ channel: OtpChannel }),
  output: z.object({ channel: OtpChannel }),
} as const;

/** Owner/admin only through the connections:write scope. */
export const accountFirstContactSet = {
  name: 'account.first_contact_set',
  input: z.object({ setting: FirstContact }),
  output: z.object({ setting: FirstContact }),
} as const;

/** Owner/admin only through the connections:write scope. */
export const accountLeadRefPolicySet = {
  name: 'account.lead_ref_policy_set',
  input: z.object({ policy: LeadRefPolicy }),
  output: z.object({ policy: LeadRefPolicy }),
} as const;
