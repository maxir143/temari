import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Scope, type CommandName, type QueryName } from '@temari/contracts';
import { and, eq, gt, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { Db } from './db/client.ts';
import { accounts, apiKeys } from './db/schema.ts';
import { CommandError } from './errors.ts';
import { newId } from './ids.ts';
import type { CommandContext, Tx } from './pipeline.ts';

export type { Scope };

export const ALL_SCOPES: Scope[] = [...Scope.options];

export type CommandAccess = Scope | 'system' | 'internal' | 'operator';

export const COMMAND_ACCESS: Record<CommandName, CommandAccess> = {
  'account.create': 'operator',
  'account.first_contact_set': 'connections:write',
  'account.human_reply_set': 'connections:write',
  'account.lead_ref_policy_set': 'connections:write',
  'account.visit_capacity_set': 'connections:write',
  'secret.set': 'connections:write',
  'secret.rotate': 'connections:write',
  'secret.remove': 'connections:write',
  'model_slot.set': 'connections:write',
  'model_slot.clear': 'connections:write',
  'property.upsert': 'properties:write',
  'project.upsert': 'properties:write',
  'zone.upsert': 'properties:write',
  'zone.delete': 'properties:write',
  'vocabulary.set': 'properties:write',
  'vocabulary.reset': 'properties:write',
  'knowledge.upsert': 'properties:write',
  'knowledge.delete': 'properties:write',
  'mcp_server.create': 'connections:write',
  'mcp_server.update': 'connections:write',
  'mcp_server.delete': 'connections:write',
  'apikey.issue': 'apikeys:write',
  'apikey.revoke': 'apikeys:write',
  'availability.set': 'leads:write',
  'calendar.set': 'leads:write',
  'calendar.delete': 'leads:write',
  'call.log': 'leads:write',
  'appointment.book': 'leads:write',
  'appointment.cancel': 'leads:write',
  'appointment.outcome': 'leads:write',
  'appointment.update': 'leads:write',
  'lead.ingest': 'leads:write',
  'lead.contact_save': 'leads:write',
  'lead.interest_save': 'leads:write',
  'lead.question_save': 'leads:write',
  'lead.question_answer': 'leads:write',
  'lead.log': 'leads:write',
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
  'lead.discard': 'leads:write',
  'lead.reopen': 'leads:write',
  'lead.merge': 'leads:write',
  'lead.purge': 'leads:write',
  'lead.opt_out': 'leads:write',
  'lead.opt_in': 'leads:write',
  'lead.opt_out_resolve': 'leads:write',
  'lead.qualify': 'leads:write',
  'metadata.set': 'leads:write',
  'message.receive': 'leads:write',
  'message.log': 'leads:write',
  'message.reply': 'leads:write',
  'message.send_email': 'leads:write',
  // Host receipts by leads:write on any outbound message.
  'message.delivery': 'leads:write',
  'message.media_describe': 'leads:write',
  'message.typing': 'leads:write',
  'message.edit': 'leads:write',
  'message.delete': 'leads:write',
  'message.react': 'leads:write',
  'conversation.ensure': 'internal',
  'conversation.remember': 'leads:write',
  'conversation.tag': 'leads:write',
  'conversation.untag': 'leads:write',
  'conversation.listen_set': 'leads:write',
  'lead.assistant_claim': 'internal',
  'assistant.schedule': 'internal',
  'lead.handoff_check': 'internal',
  'lead.assistant_release': 'internal',
  'lead.handoff': 'leads:write',
  'lead.assistant_resume': 'leads:write',
  'token_usage.record': 'internal',
  'connection.create': 'connections:write',
  'connection.disable': 'connections:write',
  'inbound.transform': 'internal',
  'inbound.load': 'internal',
  'inbound.replay': 'connections:write',
  'webhook.create': 'webhooks:write',
  'webhook.delete': 'webhooks:write',
  'webhook.fanout': 'internal',
  'lane.resume': 'connections:write',
  'event.retry': 'connections:write',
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
  'zone.list': 'properties:read',
  'vocabulary.get': 'properties:read',
  'vocabulary.search': 'properties:read',
  'knowledge.list': 'properties:read',
  'knowledge.search': 'properties:read',
  'mcp_server.list': 'connections:write',
  'availability.list': 'leads:read',
  'calendar.list': 'leads:read',
  'connection.list': 'leads:read',
  'csv_mapping.list': 'leads:read',
  'csv_file.list': 'leads:read',
  'csv_file.get': 'leads:read',
  'import.records': 'leads:read',
  'event.list': 'webhooks:write',
  'event.failed_list': 'leads:read',
  'lead.list': 'leads:read',
  'lead.get': 'leads:read',
  'lead.log_list': 'leads:read',
  'appointment.list': 'leads:read',
  'metadata.get': 'leads:read',
  'lead.messages': 'leads:read',
  'webhook.list': 'webhooks:write',
  'lane.list': 'connections:write',
  'usage.summary': 'leads:read',
  'reference.get': 'leads:read',
};

export function authorize(ctx: CommandContext, name: CommandName): void {
  const access = COMMAND_ACCESS[name];
  if (access === 'operator') {
    if (ctx.actor.type === 'operator') return;
  } else if (access === 'system') {
    if (ctx.actor.type === 'system') return;
  } else if (access === 'internal') {
    // Internal commands run from worker actors, never a tenant key.
    if (ctx.actor.type === 'system') return;
    if (ctx.accountId && ctx.actor.type === 'integration') return;
  } else if (ctx.accountId && ctx.actor.type === 'operator') {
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
  const [key] = await db
    .select()
    .from(apiKeys)
    .where(
      and(where, or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, sql`now()`))),
    )
    .limit(1);
  if (!key || key.revokedAt !== null) return null;
  return {
    id: key.id,
    accountId: key.accountId,
    scopes: key.scopes.filter((scope): scope is Scope => ALL_SCOPES.includes(scope as Scope)),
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

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** Constant-time comparison of two hex digests of the same length. */
export function hashesMatch(left: string, right: string): boolean {
  const a = Buffer.from(left, 'hex');
  const b = Buffer.from(right, 'hex');
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}

export async function resolveAccount(db: Db, emailOrId: string): Promise<string | null> {
  const isId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(emailOrId);
  const [row] = await db
    .select({ id: accounts.id })
    .from(accounts)
    .where(
      isId
        ? eq(accounts.id, emailOrId)
        : eq(accounts.email, emailOrId.trim().toLowerCase()),
    )
    .limit(1);
  return row?.id ?? null;
}

export async function insertApiKey(
  tx: Tx,
  input: {
    accountId: string;
    name: string;
    scopes: Scope[];
    expiresAt?: Date;
  },
): Promise<{ api_key_id: string; api_key: string; prefix: string }> {
  const apiKey = `tmr_${randomBytes(32).toString('base64url')}`;
  const id = newId();
  await tx.insert(apiKeys).values({
    id,
    accountId: input.accountId,
    name: input.name,
    prefix: apiKey.slice(0, 12),
    keyHash: sha256Hex(apiKey),
    scopes: input.scopes,
    expiresAt: input.expiresAt,
  });
  return { api_key_id: id, api_key: apiKey, prefix: apiKey.slice(0, 12) };
}
