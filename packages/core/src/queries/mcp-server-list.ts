import { mcpServerList } from '@temari/contracts';
import { asc, eq } from 'drizzle-orm';
import { mcpServers } from '../db/schema.ts';
import type { QueryHandler } from './pipeline.ts';

export const mcpServerListHandler: QueryHandler = async (tx, input, ctx) => {
  mcpServerList.input.parse(input);

  // Explicit columns: the key ciphertext never leaves account scope.
  const rows = await tx
    .select({
      id: mcpServers.id,
      name: mcpServers.name,
      url: mcpServers.url,
      status: mcpServers.status,
      tools: mcpServers.tools,
      keyLast4: mcpServers.keyLast4,
      updatedAt: mcpServers.updatedAt,
    })
    .from(mcpServers)
    .where(eq(mcpServers.accountId, ctx.accountId))
    .orderBy(asc(mcpServers.name));

  return {
    servers: rows.map((row) => ({
      mcp_server_id: row.id,
      name: row.name,
      url: row.url,
      status: row.status,
      tools: row.tools,
      key_last4: row.keyLast4,
      updated_at: row.updatedAt.toISOString(),
    })),
  };
};
