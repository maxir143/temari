import { apikeyList } from '@temari/contracts';
import { desc, eq } from 'drizzle-orm';
import { apiKeys } from '../db/schema.ts';
import type { Scope } from '../identity.ts';
import type { QueryHandler } from './pipeline.ts';

export const apikeyListHandler: QueryHandler = async (tx, input, ctx) => {
  apikeyList.input.parse(input);

  const rows = await tx
    .select({
      id: apiKeys.id,
      name: apiKeys.name,
      kind: apiKeys.kind,
      prefix: apiKeys.prefix,
      scopes: apiKeys.scopes,
      createdAt: apiKeys.createdAt,
      expiresAt: apiKeys.expiresAt,
      revokedAt: apiKeys.revokedAt,
    })
    .from(apiKeys)
    .where(eq(apiKeys.accountId, ctx.accountId))
    .orderBy(desc(apiKeys.createdAt), desc(apiKeys.id));

  return {
    items: rows.map((row) => ({
      api_key_id: row.id,
      name: row.name,
      kind: row.kind,
      prefix: row.prefix,
      scopes: row.scopes.filter((scope): scope is Scope => typeof scope === 'string'),
      created_at: row.createdAt.toISOString(),
      expires_at: row.expiresAt?.toISOString() ?? null,
      revoked_at: row.revokedAt?.toISOString() ?? null,
    })),
  };
};
