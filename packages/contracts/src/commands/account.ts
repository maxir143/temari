import { z } from 'zod';
import { FirstContact, OtpChannel } from '../common.ts';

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
