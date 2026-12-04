import { z } from 'zod';

/** Metadata only: the ciphertext and the key never leave the account's transaction. */
export const assistantKeyGet = {
  name: 'assistant_key.get',
  input: z.object({}),
  output: z.object({
    configured: z.boolean(),
    last4: z.string().nullable(),
    version: z.int().nullable(),
    rotated_at: z.iso.datetime().nullable(),
  }),
} as const;
