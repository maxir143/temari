import { z } from 'zod';

export const McpServerStatus = z.enum(['active', 'inactive']);
export type McpServerStatus = z.infer<typeof McpServerStatus>;

const name = z.string().trim().min(1).max(40).regex(/^[\p{L}\p{N}._-]+$/u);
const url = z.string().trim().min(1).max(2048);
const key = z.string().trim().min(8).max(4096).regex(/^\S+$/);
const tools = z.array(z.string().trim().min(1).max(64)).min(1).max(50)
  .refine((items) => new Set(items).size === items.length, {
    message: 'tools must be unique',
  });

/** The key is stored encrypted and never returned. */
export const mcpServerCreate = {
  name: 'mcp_server.create',
  description: 'Call to register an external MCP server the account wants to use. The key is encrypted and never returned, the tools list limits which tools it may call, and each account can register at most 10 servers.',
  input: z.object({
    name,
    url,
    key: key.optional(),
    tools: tools.optional(),
  }),
  output: z.object({ mcp_server_id: z.uuid() }),
} as const;

export const mcpServerUpdate = {
  name: 'mcp_server.update',
  description: "Call to change a registered server's name, URL, key, tool allowlist or status. At least one field is required; omitting the key or tools keeps them, while null clears the key or allows all tools.",
  input: z.object({
    mcp_server_id: z.uuid(),
    name: name.optional(),
    url: url.optional(),
    // Omitted keeps the stored key; null clears it.
    key: key.nullable().optional(),
    // Omitted keeps the allowlist; null allows all tools.
    tools: tools.nullable().optional(),
    status: McpServerStatus.optional(),
  }).refine(
    (patch) => patch.name !== undefined || patch.url !== undefined || patch.key !== undefined
      || patch.tools !== undefined || patch.status !== undefined,
    { message: 'at least one field besides mcp_server_id is required' },
  ),
  output: z.object({ mcp_server_id: z.uuid() }),
} as const;

export const mcpServerDelete = {
  name: 'mcp_server.delete',
  description: 'Call to stop using a registered server. Deletes it permanently; a later create is needed to bring it back.',
  input: z.object({ mcp_server_id: z.uuid() }),
  output: z.object({ deleted: z.literal(true) }),
} as const;
