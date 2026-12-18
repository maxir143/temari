import { mcpServerCreate, mcpServerDelete, mcpServerUpdate } from '@temari/contracts';
import { and, eq, ne, sql } from 'drizzle-orm';
import { accounts, mcpServers } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import type { Handler } from '../pipeline.ts';
import { encryptSecret, type SecretKey } from '../secrets.ts';
import { checkWebhookUrl } from '../webhooks/url.ts';

const MAX_SERVERS = 10;

export type McpServerConfig = {
  secretsKey: SecretKey;
  allowPrivate: boolean;
};

function checkUrl(raw: string, allowPrivate: boolean): void {
  try {
    checkWebhookUrl(raw, { allowPrivate });
  } catch (error) {
    if (error instanceof CommandError && error.code === 'invalid_input') {
      throw new CommandError('invalid_input', 'url_blocked');
    }
    throw error;
  }
}

export function createMcpServerCreateHandler(config: McpServerConfig): Handler {
  return async (tx, input, ctx) => {
    const parsed = mcpServerCreate.input.parse(input);
    if (!ctx.accountId) throw new CommandError('forbidden');
    const accountId = ctx.accountId;

    checkUrl(parsed.url, config.allowPrivate);

    // Serialize creates for this account so name checks and count cannot race.
    await tx.select({ id: accounts.id }).from(accounts)
      .where(eq(accounts.id, accountId)).for('update');

    const [duplicate] = await tx.select({ id: mcpServers.id }).from(mcpServers)
      .where(and(eq(mcpServers.accountId, accountId), eq(mcpServers.name, parsed.name)))
      .limit(1);
    if (duplicate) throw new CommandError('invalid_input', 'already_configured');

    const [count] = await tx
      .select({ value: sql<number>`count(*)::int` })
      .from(mcpServers)
      .where(eq(mcpServers.accountId, accountId));
    if ((count?.value ?? 0) >= MAX_SERVERS) {
      throw new CommandError('invalid_input', 'mcp_server_limit');
    }

    const id = newId();
    await tx.insert(mcpServers).values({
      id,
      accountId,
      name: parsed.name,
      url: parsed.url,
      keyCiphertext: parsed.key === undefined
        ? null
        : encryptSecret(parsed.key, config.secretsKey),
      keyLast4: parsed.key === undefined ? null : parsed.key.slice(-4),
      tools: parsed.tools ?? null,
      status: 'active',
      createdBy: String(ctx.actor.id).slice(0, 200),
    });

    return { output: { mcp_server_id: id }, events: [] };
  };
}

export function createMcpServerUpdateHandler(config: McpServerConfig): Handler {
  return async (tx, input, ctx) => {
    const parsed = mcpServerUpdate.input.parse(input);
    if (!ctx.accountId) throw new CommandError('forbidden');
    const accountId = ctx.accountId;

    const [existing] = await tx.select({ id: mcpServers.id }).from(mcpServers)
      .where(and(eq(mcpServers.id, parsed.mcp_server_id), eq(mcpServers.accountId, accountId)))
      .limit(1);
    if (!existing) throw new CommandError('not_found', 'mcp_server_not_found');

    if (parsed.url !== undefined) checkUrl(parsed.url, config.allowPrivate);

    if (parsed.name !== undefined) {
      await tx.select({ id: accounts.id }).from(accounts)
        .where(eq(accounts.id, accountId)).for('update');
      const [duplicate] = await tx.select({ id: mcpServers.id }).from(mcpServers)
        .where(and(
          eq(mcpServers.accountId, accountId),
          eq(mcpServers.name, parsed.name),
          ne(mcpServers.id, parsed.mcp_server_id),
        ))
        .limit(1);
      if (duplicate) throw new CommandError('invalid_input', 'already_configured');
    }

    const patch: Partial<typeof mcpServers.$inferInsert> = { updatedAt: new Date() };
    if (parsed.name !== undefined) patch.name = parsed.name;
    if (parsed.url !== undefined) patch.url = parsed.url;
    if (parsed.key !== undefined) {
      if (parsed.key === null) {
        patch.keyCiphertext = null;
        patch.keyLast4 = null;
      } else {
        patch.keyCiphertext = encryptSecret(parsed.key, config.secretsKey);
        patch.keyLast4 = parsed.key.slice(-4);
      }
    }
    if (parsed.tools !== undefined) patch.tools = parsed.tools;
    if (parsed.status !== undefined) patch.status = parsed.status;

    await tx.update(mcpServers)
      .set(patch)
      .where(and(eq(mcpServers.id, parsed.mcp_server_id), eq(mcpServers.accountId, accountId)));

    return { output: { mcp_server_id: parsed.mcp_server_id }, events: [] };
  };
}

export const mcpServerDeleteHandler: Handler = async (tx, input, ctx) => {
  const parsed = mcpServerDelete.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const deleted = await tx.delete(mcpServers)
    .where(and(
      eq(mcpServers.id, parsed.mcp_server_id),
      eq(mcpServers.accountId, ctx.accountId),
    ))
    .returning({ id: mcpServers.id });
  if (deleted.length === 0) throw new CommandError('not_found', 'mcp_server_not_found');

  return { output: { deleted: true as const }, events: [] };
};
