import { z } from 'zod';
import { McpServerStatus } from '../commands/mcp-server.ts';

/** Never exposes the stored key or its ciphertext. */
export const mcpServerList = {
  name: 'mcp_server.list',
  input: z.object({}),
  output: z.object({
    servers: z.array(z.object({
      mcp_server_id: z.uuid(),
      name: z.string(),
      url: z.string(),
      status: McpServerStatus,
      tools: z.array(z.string()).nullable(),
      key_last4: z.string().nullable(),
      updated_at: z.iso.datetime(),
    })),
  }),
} as const;
