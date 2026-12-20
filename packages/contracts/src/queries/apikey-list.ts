import { z } from 'zod';
import { Scope } from '../common.ts';

/**
 * Settings view of this account's API keys. Display-safe columns only: the raw
 * key is shown once at issue and never leaves the database afterwards.
 */
export const apikeyList = {
  name: 'apikey.list',
  description: 'Call to review this account\'s API keys before revoking one. Returns display-safe rows only: the raw key was shown once at issue and cannot be recovered.',
  input: z.object({}),
  output: z.object({
    items: z.array(z.object({
      api_key_id: z.uuid(),
      name: z.string(),
      prefix: z.string(),
      scopes: z.array(Scope),
      created_at: z.iso.datetime(),
      expires_at: z.iso.datetime().nullable(),
      revoked_at: z.iso.datetime().nullable(),
    })),
  }),
} as const;
