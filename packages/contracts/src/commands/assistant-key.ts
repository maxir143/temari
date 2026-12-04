import { z } from 'zod';

/** The key itself is never returned: only the ciphertext is stored, and only last4 is shown. */
const apiKey = z.string().trim().min(8).max(512).regex(/^\S+$/);
const stored = z.object({
  last4: z.string().length(4),
  version: z.int().min(1),
});

export const assistantKeySet = {
  name: 'assistant_key.set',
  input: z.object({ api_key: apiKey }),
  output: stored,
} as const;

export const assistantKeyRotate = {
  name: 'assistant_key.rotate',
  input: z.object({ api_key: apiKey }),
  output: stored,
} as const;

/** Removing the account key restores the platform fallback, if one is configured. */
export const assistantKeyRemove = {
  name: 'assistant_key.remove',
  input: z.object({}),
  output: z.object({ removed: z.literal(true) }),
} as const;
