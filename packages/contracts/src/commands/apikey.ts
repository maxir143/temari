import { z } from 'zod';
import { Scope } from '../common.ts';

export const apikeyIssue = {
  name: 'apikey.issue',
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
  input: z.object({ api_key_id: z.uuid() }),
  output: z.object({ revoked: z.literal(true) }),
} as const;
