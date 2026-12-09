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

/**
 * Temporary agent-setup key: kind `setup`, 24h expiry, never carries
 * `apikeys:write`. Shown once. The user pastes the connect command to their
 * own agent; the agent runs first-time setup, then a human exchanges it.
 */
export const apikeySetupIssue = {
  name: 'apikey.setup_issue',
  input: z.object({}),
  output: z.object({
    api_key_id: z.uuid(),
    api_key: z.string(),
    prefix: z.string(),
    expires_at: z.iso.datetime(),
  }),
} as const;

/**
 * Human-only, panel-side exchange: revokes one `setup` key of this account
 * and issues a permanent key in one transaction. The permanent key is shown
 * once here and never returned through MCP, so it never transits the agent.
 * A setup key cannot call this; exchange keys are single use.
 */
export const apikeyExchange = {
  name: 'apikey.exchange',
  input: z.object({ setup_key_id: z.uuid() }),
  output: z.object({
    api_key_id: z.uuid(),
    api_key: z.string(),
    prefix: z.string(),
  }),
} as const;
