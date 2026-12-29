import {
  commands,
  events,
  EventEnvelope,
  type Actor,
  type CommandName,
  type EventType,
  type MediaLink,
  type MessageCategory,
} from '@temari/contracts';
import { createHash } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import type { Db } from './db/client.ts';
import { chunks } from './db/chunks.ts';
import { idempotencyKeys, outbox } from './db/schema.ts';
import { CommandError } from './errors.ts';
import { authorize, type Scope } from './identity.ts';
import { newId } from './ids.ts';
import { withAccount, withSystem, type Tx } from './db/scope.ts';
import { defaultHandlers } from './commands/index.ts';
import { resolveLeadId, resolveLeadInput } from './leads/merge.ts';
import type { InventoryScope } from './inventory/scope.ts';

export type { Tx } from './db/scope.ts';

export type CommandContext = {
  accountId: string | null;
  actor: Actor;
  correlationId: string;
  idempotencyKey?: string;
  scopes?: Scope[];
  /** Internal only: our code, from loadInventoryScope, limits the homes the reads return. */
  inventoryScope?: InventoryScope;
  /** Internal only: our code, never the model or a public input, sets a message category. */
  automation?: { category: MessageCategory; activityId?: string; offeredTimes?: string[] };
  /** Internal only: re-check the reply/follow-up anchor inside the send transaction. */
  anchor?: {
    /** The newest inbound the reply was generated for; omitted once restarts are exhausted. */
    inboundId?: string;
    /** The newest message a follow-up was anchored to. */
    newestMessageId?: string;
    /** The session's last edited-inbound time the reply was built on; null when none. */
    leadEditedAt?: Date | null;
    /** The inbound the reply points at; a human or another run must not have answered it. */
    unansweredInboundId?: string;
    /** The lead must still be active (handoff and booked runs may pass false). */
    requireActive?: boolean;
    /** The assistant lease must still belong to this run id. */
    runId?: string;
  };
  /** Internal only: the stored name or email the edited text of the lead held; a new value replaces it. */
  contactCorrection?: { name?: string; email?: string };
  /** Internal only: the run's final message (or the fixed handoff line) stored in the handoff transaction. */
  handoffReply?: {
    body?: string;
    attachments?: MediaLink[];
    replyToMessageId?: string;
    category: MessageCategory;
    activityId?: string;
  };
  /** Internal only: the fixed handoff line added only when `handoff_message` does not send. */
  handoffLine?: {
    body: string;
    replyToMessageId?: string;
  };
};

export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

/** Keys sorted at every level and undefined dropped, so the same input always hashes the same. */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const object = value as Record<string, unknown>;
  const entries = Object.keys(object)
    .sort()
    .filter((key) => object[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`);
  return `{${entries.join(',')}}`;
}

/**
 * Only api_key and operator callers get a body check: worker retries under a key may carry
 * other model text (listen, schedule, fan-out), and those must keep replaying the stored result.
 */
const BODY_CHECKED_ACTORS = new Set<Actor['type']>(['api_key', 'operator']);

/** One-time secrets must never be replayed or stored in the idempotency result. */
const SECRET_OUTPUT_COMMANDS = new Set<CommandName>([
  'account.create',
  'apikey.issue',
  'connection.create',
  'webhook.create',
]);

export type EmittedEvent = {
  type: EventType;
  accountId: string | null;
  subject: string;
  data: unknown;
  /** Outbox lane for the circuit breaker. Omitted: no breaker. */
  lane?: string;
  /** Outbox availability; omitted means now. */
  availableAt?: Date;
};

/**
 * Input is `any` here because the pipeline narrows it with the contract schema first.
 * A handler may return `{ output, events, fail }`: its writes are committed, but no
 * events or idempotency row are stored and `fail` is thrown after the commit.
 */
export type Handler = (
  tx: Tx,
  input: any,
  ctx: CommandContext,
) => Promise<{ output: unknown; events: EmittedEvent[]; fail?: CommandError }>;

class CommitThenFail {
  constructor(readonly error: CommandError) {}
}

export function outboxRow(event: EmittedEvent, actor: Actor, correlationId: string) {
  const data = (events[event.type].data as { parse(value: unknown): unknown }).parse(event.data);
  const envelope = EventEnvelope.parse({
    specversion: '1.0',
    id: newId(),
    type: event.type,
    source: event.accountId === null ? 'temari/system' : `temari/accounts/${event.accountId}`,
    subject: event.subject,
    time: new Date().toISOString(),
    data,
    temariactor: actor,
    temaricorrelation: correlationId,
  });
  return {
    id: envelope.id,
    accountId: event.accountId,
    type: envelope.type,
    subject: envelope.subject,
    lane: event.lane ?? null,
    ...(event.availableAt === undefined ? {} : { availableAt: event.availableAt }),
    envelope,
  };
}

type AttemptTrace = {
  rawLeadId?: string;
  resolvedLeadId?: string;
};

async function executeOnce(
  db: Db,
  name: CommandName,
  rawInput: unknown,
  ctx: CommandContext,
  handlers: Partial<Record<CommandName, Handler>> = defaultHandlers,
  trace?: AttemptTrace,
): Promise<unknown> {
  if (!Object.hasOwn(commands, name)) {
    throw new CommandError('unknown_command', `Unknown command: ${String(name)}`);
  }

  const parsedInput = commands[name].input.safeParse(rawInput);
  if (!parsedInput.success) {
    throw new CommandError('invalid_input', `Invalid input for ${String(name)}`, parsedInput.error.issues);
  }

  authorize(ctx, name);

  const handler = handlers[name];
  if (!handler) {
    throw new CommandError('unknown_command', `No handler for command: ${String(name)}`);
  }

  const idempotency = ctx.idempotencyKey && ctx.accountId ? {
    key: ctx.idempotencyKey,
    accountId: ctx.accountId,
    inputHash: createHash('sha256').update(canonicalJson(parsedInput.data)).digest('hex'),
  } : null;

  const run = async (tx: Tx): Promise<unknown> => {
    if (idempotency) {
      const [existing] = await tx
        .select({
          command: idempotencyKeys.command,
          inputHash: idempotencyKeys.inputHash,
          result: idempotencyKeys.result,
          createdAt: idempotencyKeys.createdAt,
        })
        .from(idempotencyKeys)
        .where(
          and(
            eq(idempotencyKeys.accountId, idempotency.accountId),
            eq(idempotencyKeys.key, idempotency.key),
          ),
        );

      if (existing) {
        if (existing.command !== name) {
          throw new CommandError(
            'idempotency_conflict',
            `Idempotency key ${idempotency.key} was used for ${existing.command}`,
          );
        }
        if (existing.createdAt.getTime() > Date.now() - IDEMPOTENCY_TTL_MS) {
          if (BODY_CHECKED_ACTORS.has(ctx.actor.type) && existing.inputHash !== idempotency.inputHash) {
            throw new CommandError(
              'idempotency_conflict',
              `Idempotency key ${idempotency.key} was used with another body`,
            );
          }
          if (SECRET_OUTPUT_COMMANDS.has(name)) {
            throw new CommandError('idempotency_conflict', 'one-time secret cannot be replayed');
          }
          return (commands[name].output as { parse(value: unknown): unknown }).parse(existing.result);
        }
        await tx.delete(idempotencyKeys).where(
          and(
            eq(idempotencyKeys.accountId, idempotency.accountId),
            eq(idempotencyKeys.key, idempotency.key),
          ),
        );
      }
    }

    const input = await resolveLeadInput(tx, ctx.accountId, parsedInput.data);
    if (trace && parsedInput.data !== null && typeof parsedInput.data === 'object' && !Array.isArray(parsedInput.data)) {
      const rawLeadId = (parsedInput.data as Record<string, unknown>).lead_id;
      const resolvedLeadId = input !== null && typeof input === 'object' && !Array.isArray(input)
        ? (input as Record<string, unknown>).lead_id
        : undefined;
      if (typeof rawLeadId === 'string' && typeof resolvedLeadId === 'string') {
        trace.rawLeadId = rawLeadId;
        trace.resolvedLeadId = resolvedLeadId;
      }
    }
    const result = await handler(tx, input, ctx);
    if (result.fail) return new CommitThenFail(result.fail);

    const envelopes = result.events.map((event) => outboxRow(event, ctx.actor, ctx.correlationId));
    for (const batch of chunks(envelopes, 500)) {
      await tx.insert(outbox).values(batch);
    }

    const output = (commands[name].output as { parse(value: unknown): unknown }).parse(result.output);
    if (idempotency) {
      // shortcut: idempotency_keys rows are never purged (each MCP write adds one), add a periodic delete of rows older than IDEMPOTENCY_TTL_MS when the table grows
      await tx.insert(idempotencyKeys).values({
        ...idempotency,
        command: name,
        // JSON null (not SQL NULL) keeps the not-null column satisfied without storing the secret.
        result: SECRET_OUTPUT_COMMANDS.has(name) ? sql`'null'::jsonb` : output,
      });
    }
    return output;
  };

  const result = await (ctx.accountId === null
    ? withSystem(db, run)
    : withAccount(db, ctx.accountId, run));
  if (result instanceof CommitThenFail) throw result.error;
  return result;
}

function hasPgCode(error: unknown, expected: string): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: unknown }).code;
  const cause = (error as { cause?: unknown }).cause;
  const causeCode = cause && typeof cause === 'object'
    ? (cause as { code?: unknown }).code
    : undefined;
  return code === expected || causeCode === expected;
}

function isUniqueViolation(error: unknown): boolean {
  return hasPgCode(error, '23505');
}

function isForeignKeyViolation(error: unknown): boolean {
  return hasPgCode(error, '23503');
}

/** True when a command committed under this account and key within the replay window. */
export async function hasIdempotencyKey(
  db: Db,
  accountId: string,
  key: string,
): Promise<boolean> {
  return withAccount(db, accountId, async (tx) => {
    const [row] = await tx
      .select({ createdAt: idempotencyKeys.createdAt })
      .from(idempotencyKeys)
      .where(and(
        eq(idempotencyKeys.accountId, accountId),
        eq(idempotencyKeys.key, key),
      ))
      .limit(1);
    return row !== undefined && row.createdAt.getTime() > Date.now() - IDEMPOTENCY_TTL_MS;
  });
}

export async function executeCommand(
  db: Db,
  name: CommandName,
  rawInput: unknown,
  ctx: CommandContext,
  handlers: Partial<Record<CommandName, Handler>> = defaultHandlers,
): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    const trace: AttemptTrace = {};
    try {
      return await executeOnce(db, name, rawInput, ctx, handlers, trace);
    } catch (error) {
      if (attempt > 0) throw error;
      // A unique race is transient: replaying lets the command see the row the concurrent writer committed.
      if (isUniqueViolation(error)) continue;
      // A concurrent merge deleted the lead this attempt read: the child write hit its FK.
      if (isForeignKeyViolation(error)) continue;
      // Or the lead row was gone by the time the handler read it: replay lands on the survivor.
      if (
        ctx.accountId !== null
        && trace.rawLeadId !== undefined
        && trace.resolvedLeadId !== undefined
      ) {
        const accountId = ctx.accountId;
        const rawLeadId = trace.rawLeadId;
        const currentLeadId = await withAccount(db, accountId, (tx) =>
          resolveLeadId(tx, accountId, rawLeadId));
        if (currentLeadId !== trace.resolvedLeadId) continue;
      }
      throw error;
    }
  }
}
