import { z } from 'zod';
import { Email } from '../common.ts';

export const authOtpRequestedV1 = {
  type: 'temari.auth.otp_requested.v1',
  label: 'Código de acceso solicitado',
  group: 'Sistema',
  data: z.object({
    email: Email,
    code: z.string(),
    expires_at: z.iso.datetime(),
  }),
} as const;
