import { z } from 'zod';
import { Email } from '../common.ts';

export const authOtpRequestedV1 = {
  type: 'temari.auth.otp_requested.v1',
  data: z.object({
    email: Email,
    code: z.string(),
    expires_at: z.iso.datetime(),
  }),
  internal: true,
} as const;
