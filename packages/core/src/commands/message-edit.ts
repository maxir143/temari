import { messageEdit, type MessageVersion } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { isOptOutRequest } from '../conversations/receive.ts';
import { conversations, leads, messages } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { EmittedEvent, Handler, Tx } from '../pipeline.ts';

const ACTOR_TYPES = ['api_key', 'operator'] as const;

type Target = { message_id?: string; ref_source?: string; ref_id?: string };

/**
 * Finds the message a host named and locks it: the lead row first, then the message,
 * the order every message write uses. Unknown message is not_found.
 */
export async function lockMessageTarget(tx: Tx, accountId: string, target: Target) {
  // withMessageTarget guarantees one of the two forms; the empty fallbacks never match.
  const where = target.message_id !== undefined
    ? eq(messages.id, target.message_id)
    : and(eq(messages.refSource, target.ref_source ?? ''), eq(messages.refId, target.ref_id ?? ''));
  const [located] = await tx
    .select({ leadId: conversations.leadId })
    .from(messages)
    .innerJoin(conversations, and(
      eq(conversations.id, messages.conversationId),
      eq(conversations.accountId, messages.accountId),
    ))
    .where(and(eq(messages.accountId, accountId), where))
    .limit(1);
  if (!located) throw new CommandError('not_found', 'message_not_found');

  const [lead] = await tx
    .select({ id: leads.id, refSource: leads.refSource, refId: leads.refId })
    .from(leads)
    .where(and(eq(leads.id, located.leadId), eq(leads.accountId, accountId)))
    .limit(1)
    .for('update');
  if (!lead) throw new CommandError('not_found', 'message_not_found');

  const [message] = await tx
    .select({
      id: messages.id,
      conversationId: messages.conversationId,
      direction: messages.direction,
      body: messages.body,
      logged: messages.logged,
      versions: messages.versions,
      reaction: messages.reaction,
      deletedAt: messages.deletedAt,
      refSource: messages.refSource,
      refId: messages.refId,
    })
    .from(messages)
    .where(and(eq(messages.accountId, accountId), where))
    .limit(1)
    .for('update');
  if (!message) throw new CommandError('not_found', 'message_not_found');
  return { lead, message };
}

export const messageEditHandler: Handler = async (tx, input, ctx) => {
  const parsed = messageEdit.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (!(ACTOR_TYPES as readonly string[]).includes(ctx.actor.type)) throw new CommandError('forbidden');
  const accountId = ctx.accountId;

  const { lead, message } = await lockMessageTarget(tx, accountId, parsed);
  const versions: MessageVersion[] = message.versions;
  const version = versions.length + 1;
  const noop = { output: { message_id: message.id, version, edited: false }, events: [] };
  // A late edit must not bring a deleted message back: its text is gone for the lead.
  if (message.deletedAt !== null || message.body === parsed.body) return noop;
  const now = new Date();
  const at = parsed.occurred_at === undefined ? now : new Date(parsed.occurred_at);
  const newest = versions.at(-1);
  // A retry or a late event: the newest change already happened after this one.
  if (newest !== undefined && at.getTime() < new Date(newest.at).getTime()) return noop;

  const [session] = await tx
    .select({
      id: conversations.id,
      meta: conversations.meta,
      optOutRequestedAt: conversations.optOutRequestedAt,
    })
    .from(conversations)
    .where(eq(conversations.id, message.conversationId))
    .limit(1);
  if (!session) throw new CommandError('not_found', 'message_not_found');
  const cap = session.meta.max_body_chars;
  if (message.direction === 'inbound' && cap !== undefined && parsed.body.length > cap) {
    throw new CommandError('invalid_input', 'body exceeds the channel limit');
  }

  await tx.update(messages)
    .set({
      body: parsed.body,
      versions: [...versions, { body: message.body, at: at.toISOString() }],
      updatedAt: now,
    })
    .where(and(eq(messages.id, message.id), eq(messages.accountId, accountId)));

  const events: EmittedEvent[] = [{
    type: 'temari.message.edited.v1',
    accountId,
    subject: `lead/${lead.id}`,
    data: {
      lead_id: lead.id,
      conversation_id: session.id,
      message_id: message.id,
      direction: message.direction,
      logged: message.logged,
      version: version + 1,
      ref_source: message.refSource,
      ref_id: message.refId,
    },
  }];
  // An edited lead message can change the intent; the reply guard sees lead_edited_at.
  if (message.direction === 'inbound' && !message.logged) {
    const requestedOut = session.optOutRequestedAt === null
      && await isOptOutRequest(tx, accountId, parsed.body);
    await tx.update(conversations)
      .set({
        leadEditedAt: now,
        ...(requestedOut ? { optOutRequestedAt: now } : {}),
      })
      .where(eq(conversations.id, session.id));
    if (requestedOut) {
      events.push({
        type: 'temari.lead.opt_out_requested.v1',
        accountId,
        subject: `lead/${lead.id}`,
        data: {
          lead_id: lead.id,
          ref_source: lead.refSource,
          ref_id: lead.refId,
          conversation_id: session.id,
          message_id: message.id,
        },
      });
    }
  }

  return {
    output: { message_id: message.id, version: version + 1, edited: true },
    events,
  };
};
