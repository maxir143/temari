import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Scope, type CommandName, type QueryName } from '@temari/contracts';
import { and, eq, gt, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import type { Db } from './db/client.ts';
import { apiKeys, memberships, oauthNonces } from './db/schema.ts';
import { CommandError } from './errors.ts';
import { newId } from './ids.ts';
import type { CommandContext, Tx } from './pipeline.ts';
import { decodeSecretsKey, type SecretKey } from './secrets.ts';

export type { Scope };
export type Role = 'owner' | 'admin' | 'agent';

const ALL_SCOPES: Scope[] = [...Scope.options];

export const ROLE_SCOPES: Record<Role, Scope[]> = {
  owner: [...ALL_SCOPES],
  admin: [...ALL_SCOPES],
  agent: ['leads:read', 'leads:write', 'properties:read'],
};

export type CommandAccess = Scope | 'public' | 'system' | 'internal';

export const COMMAND_ACCESS: Record<CommandName, CommandAccess> = {
  'account.otp_channel_set': 'connections:write',
  'account.first_contact_set': 'connections:write',
  'account.lead_ref_policy_set': 'connections:write',
  'secret.set': 'connections:write',
  'secret.rotate': 'connections:write',
  'secret.remove': 'connections:write',
  'model_slot.set': 'connections:write',
  'model_slot.clear': 'connections:write',
  'property.upsert': 'properties:write',
  'project.upsert': 'properties:write',
  'vocabulary.set': 'properties:write',
  'vocabulary.reset': 'properties:write',
  'knowledge.upsert': 'properties:write',
  'knowledge.delete': 'properties:write',
  'mcp_server.create': 'connections:write',
  'mcp_server.update': 'connections:write',
  'mcp_server.delete': 'connections:write',
  'auth.otp_request': 'public',
  'auth.otp_verify': 'public',
  'auth.logout': 'leads:read',
  'apikey.issue': 'apikeys:write',
  'apikey.revoke': 'apikeys:write',
  'apikey.setup_issue': 'leads:read',
  'apikey.exchange': 'leads:read',
  'setup.start': 'leads:read',
  'availability.set': 'leads:write',
  'appointment.book': 'leads:write',
  'appointment.cancel': 'leads:write',
  'appointment.outcome': 'leads:write',
  'lead.ingest': 'leads:write',
  'csv_mapping.save': 'leads:write',
  'csv_mapping.delete': 'leads:write',
  'csv_file.upload': 'leads:write',
  'csv_file.retag': 'leads:write',
  'csv_file.test': 'leads:write',
  'csv_file.set_strategy': 'leads:write',
  'csv_file.start': 'leads:write',
  'csv_file.retry': 'leads:write',
  'csv.transform_preview': 'leads:read',
  'csv_file.settle': 'internal',
  'lead.trash': 'leads:write',
  'lead.reopen': 'leads:write',
  'lead.opt_out': 'leads:write',
  'lead.opt_in': 'leads:write',
  'lead.opt_out_resolve': 'leads:write',
  'lead.qualify': 'leads:write',
  'metadata.set': 'leads:write',
  'message.receive': 'leads:write',
  'message.reply': 'leads:write',
  // Internal receipts by leads:write (host or worker); the handler keeps transports system-only.
  'message.delivery': 'leads:write',
  'conversation.ensure': 'internal',
  'conversation.remember': 'leads:write',
  'lead.assistant_claim': 'internal',
  'assistant.schedule': 'internal',
  'lead.assistant_release': 'internal',
  'lead.handoff': 'leads:write',
  'lead.assistant_resume': 'leads:write',
  'model_call.record': 'internal',
  'connection.create': 'connections:write',
  'connection.disable': 'connections:write',
  'inbound.accept': 'internal',
  'inbound.transform': 'internal',
  'inbound.load': 'internal',
  'inbound.replay': 'connections:write',
  'waitlist.join': 'public',
  'webhook.create': 'webhooks:write',
  'webhook.delete': 'webhooks:write',
  'webhook.fanout': 'internal',
  'lane.resume': 'connections:write',
  'assistant_config.create': 'connections:write',
  'assistant_config.overwrite': 'connections:write',
  'assistant_config.set_active': 'connections:write',
  'conversation.assistant_repin': 'connections:write',
};

export const QUERY_ACCESS: Record<QueryName, Scope> = {
  'account.me': 'leads:read',
  'assistant_config.list': 'connections:write',
  'setup.status': 'leads:read',
  'apikey.list': 'leads:read',
  'secret.get': 'connections:write',
  'secret.list': 'connections:write',
  'model_slot.list': 'connections:write',
  'property.brief': 'properties:read',
  'property.get': 'properties:read',
  'property.list': 'properties:read',
  'property.search': 'properties:read',
  'project.get': 'properties:read',
  'project.list': 'properties:read',
  'vocabulary.get': 'properties:read',
  'vocabulary.search': 'properties:read',
  'knowledge.list': 'properties:read',
  'knowledge.search': 'properties:read',
  'mcp_server.list': 'connections:write',
  'availability.list': 'leads:read',
  'connection.list': 'leads:read',
  'csv_mapping.list': 'leads:read',
  'csv_file.list': 'leads:read',
  'csv_file.get': 'leads:read',
  'import.records': 'leads:read',
  'event.list': 'webhooks:write',
  'lead.list': 'leads:read',
  'lead.get': 'leads:read',
  'metadata.get': 'leads:read',
  'lead.messages': 'leads:read',
  'webhook.list': 'webhooks:write',
  'lane.list': 'connections:write',
  'usage.summary': 'leads:read',
};

export function authorize(ctx: CommandContext, name: CommandName): void {
  const access = COMMAND_ACCESS[name];
  if (access === 'public') return;
  if (access === 'system') {
    if (ctx.actor.type === 'system') return;
  } else if (access === 'internal') {
    // Cross-account system jobs (mailbox leasing) have no tenant to scope to.
    if (ctx.actor.type === 'system') return;
    if (ctx.accountId && ctx.actor.type === 'integration') return;
  } else if (
    name === 'connection.disable' && ctx.accountId && ctx.actor.type === 'integration'
  ) {
    // The worker disables a mailbox on an invalid grant with an integration actor.
    return;
  } else if (
    name === 'message.delivery' && ctx.accountId && ctx.actor.type === 'system'
  ) {
    // The worker writes transport receipts with a scopeless system actor.
    return;
  } else if (ctx.accountId && ctx.scopes?.includes(access)) {
    return;
  }
  throw new CommandError('forbidden', `Forbidden: ${name}`);
}

export type AuthenticatedApiKey = {
  accountId: string;
  actor: { type: 'api_key'; id: string };
  scopes: Scope[];
};

type ActiveApiKey = {
  id: string;
  accountId: string;
  scopes: Scope[];
};

/** One lookup for both raw-key authentication and a known key id. */
async function findActiveApiKey(db: Db, where: SQL): Promise<ActiveApiKey | null> {
  const [row] = await db
    .select({ key: apiKeys, role: memberships.role })
    .from(apiKeys)
    .innerJoin(
      memberships,
      and(
        eq(memberships.accountId, apiKeys.accountId),
        eq(memberships.userId, apiKeys.createdByUserId),
      ),
    )
    .where(
      and(
        where,
        or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, sql`now()`)),
      ),
    )
    .limit(1);
  if (!row || row.key.revokedAt !== null) return null;
  if (!Object.hasOwn(ROLE_SCOPES, row.role)) return null;

  const allowed = ROLE_SCOPES[row.role as Role];
  return {
    id: row.key.id,
    accountId: row.key.accountId,
    scopes: row.key.scopes.filter((scope): scope is Scope => allowed.includes(scope as Scope)),
  };
}

export async function authenticateApiKey(
  db: Db,
  rawKey: string,
): Promise<AuthenticatedApiKey | null> {
  // shortcut: last_used_at not tracked, add when the panel shows key usage
  const key = await findActiveApiKey(db, eq(apiKeys.keyHash, sha256Hex(rawKey)));
  if (!key) return null;
  return {
    accountId: key.accountId,
    actor: { type: 'api_key', id: key.id },
    scopes: key.scopes,
  };
}

export async function apiKeyCanConnect(
  db: Db,
  apiKeyId: string,
  accountId: string,
): Promise<boolean> {
  const key = await findActiveApiKey(
    db,
    sql`${eq(apiKeys.id, apiKeyId)} and ${eq(apiKeys.accountId, accountId)}`,
  );
  return key?.scopes.includes('connections:write') ?? false;
}

/** Inserts a nonce once; expired nonces are pruned in the same transaction. */
export async function consumeOAuthNonce(
  db: Db,
  nonce: string,
  expiresAt: number,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const inserted = await tx
      .insert(oauthNonces)
      .values({ nonce, expiresAt: new Date(expiresAt) })
      .onConflictDoNothing()
      .returning({ nonce: oauthNonces.nonce });
    await tx.delete(oauthNonces).where(lt(oauthNonces.expiresAt, sql`now()`));
    return inserted.length === 1;
  });
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export type OtpHasher = (id: string, code: string) => string;

/** A database leak must not let someone brute-force a six-digit code offline. */
export function createOtpHasher(secretsKey: SecretKey): OtpHasher {
  const key = typeof secretsKey === 'string' ? decodeSecretsKey(secretsKey) : secretsKey;
  return (id, code) => createHmac('sha256', key)
    .update(`${id}:${code}`)
    .digest('hex');
}

/** Constant-time comparison of two hex digests of the same length. */
export function hashesMatch(left: string, right: string): boolean {
  const a = Buffer.from(left, 'hex');
  const b = Buffer.from(right, 'hex');
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}

export async function insertApiKey(
  tx: Tx,
  input: {
    accountId: string;
    userId: string;
    name: string;
    scopes: Scope[];
    kind?: 'permanent' | 'setup';
    expiresAt?: Date;
  },
): Promise<{ api_key_id: string; api_key: string; prefix: string }> {
  const apiKey = `tmr_${randomBytes(32).toString('base64url')}`;
  const id = newId();
  await tx.insert(apiKeys).values({
    id,
    accountId: input.accountId,
    createdByUserId: input.userId,
    name: input.name,
    prefix: apiKey.slice(0, 12),
    keyHash: sha256Hex(apiKey),
    scopes: input.scopes,
    kind: input.kind ?? 'permanent',
    expiresAt: input.expiresAt,
  });
  return { api_key_id: id, api_key: apiKey, prefix: apiKey.slice(0, 12) };
}
