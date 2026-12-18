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
  input: z.object({ mcp_server_id: z.uuid() }),
  output: z.object({ deleted: z.literal(true) }),
} as const;
