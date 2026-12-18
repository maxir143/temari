import { and, asc, eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { mcpServers } from '../db/schema.ts';
import { withAccount } from '../db/scope.ts';

export type ActiveMcpServer = {
  id: string;
  name: string;
  url: string;
  tools: string[] | null;
  keyCiphertext: string | null;
};

/** Account-scoped fetch of the active host MCP servers for one assistant run. */
export async function loadActiveMcpServers(
  db: Db,
  accountId: string,
): Promise<ActiveMcpServer[]> {
  return withAccount(db, accountId, async (tx) => tx
    .select({
      id: mcpServers.id,
      name: mcpServers.name,
      url: mcpServers.url,
      tools: mcpServers.tools,
      keyCiphertext: mcpServers.keyCiphertext,
    })
    .from(mcpServers)
    .where(and(
      eq(mcpServers.accountId, accountId),
      eq(mcpServers.status, 'active'),
    ))
    .orderBy(asc(mcpServers.createdAt), asc(mcpServers.id)));
}
