import { z } from 'zod';
import { Country, Email, MetadataPatch, RefId, RefSource, withRefPair } from '../common.ts';

export const authOtpRequest = {
  name: 'auth.otp_request',
  input: z.object({ email: Email }),
  output: z.object({
    ok: z.literal(true),
  }),
} as const;

export const authOtpVerify = {
  name: 'auth.otp_verify',
  input: z.object({
    email: Email,
    code: z.string().regex(/^[0-9]{6}$/),
    account_id: z.uuid().optional(),
    session: z.boolean().default(false),
    account: withRefPair(z
      .object({
        name: z.string().trim().min(1).max(120),
        country: Country,
        timezone: z.string().min(1),
        ref_source: RefSource.optional(),
        ref_id: RefId.optional(),
        metadata: MetadataPatch.optional(),
      }))
      .optional(),
  }),
  output: z.object({
    api_key: z.string().optional().describe(
      'omitted when session=true; the key is set as the tmr_session cookie',
    ),
    account_id: z.uuid(),
    user_id: z.uuid(),
    created: z.boolean(),
  }),
} as const;

export const authLogout = {
  name: 'auth.logout',
  input: z.object({}),
  output: z.object({ ok: z.literal(true) }),
} as const;
