import { z } from 'zod';
import { McpServerStatus } from '../commands/mcp-server.ts';

/** Never exposes the stored key or its ciphertext. */
export const mcpServerList = {
  name: 'mcp_server.list',
  description: 'Call to review the account\'s registered host MCP servers before updating one. The key is never returned, only last4; a null tools list allows every tool.',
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
