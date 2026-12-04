import { z } from 'zod';
import { Email } from '../common.ts';

export const waitlistJoin = {
  name: 'waitlist.join',
  input: z.object({
    email: Email,
  }),
  output: z.object({ ok: z.literal(true) }),
} as const;
