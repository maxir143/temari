import { z } from 'zod';
import { Country, Email } from '../common.ts';

export const waitlistJoin = {
  name: 'waitlist.join',
  input: z.object({
    email: Email,
    name: z.string().trim().max(200).optional(),
    company: z.string().trim().max(200).optional(),
    country: Country,
  }),
  output: z.object({ ok: z.literal(true) }),
} as const;
