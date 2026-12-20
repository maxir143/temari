import { z } from 'zod';
import { Scope } from '../common.ts';

export const apikeyIssue = {
  name: 'apikey.issue',
  description: 'Call to mint a scoped API key for an integration. Requires apikeys:write, scopes cannot exceed the caller rights, and the secret is shown once.',
  input: z.object({
    name: z.string().trim().min(1).max(80),
    scopes: z.array(Scope).min(1),
  }),
  output: z.object({
    api_key_id: z.uuid(),
    api_key: z.string(),
    prefix: z.string(),
  }),
} as const;

export const apikeyRevoke = {
  name: 'apikey.revoke',
  description: 'Call to invalidate an API key that should stop working. Only keys in the caller account can be revoked, and the change takes effect immediately.',
  input: z.object({ api_key_id: z.uuid() }),
  output: z.object({ revoked: z.literal(true) }),
} as const;
