import { messageReceive } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { loadOrCreateSession } from '../conversations/conversation.ts';
import { conversations, leads, messages } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import type { EmittedEvent, Handler } from '../pipeline.ts';

const ACTOR_TYPES = ['user', 'api_key', 'system'];

/**
 * An opt-out keyword is an intent, not an opt-out: only a human or the agent may
 * execute `lead.opt_out`, so the session carries the pending request instead.
 */
const OPT_OUT_INTENT = /\b(baja|bajas|no me escriban|no molestar|no contactar|stop|unsubscribe)\b/iu;

export const messageReceiveHandler: Handler = async (tx, input, ctx) => {
  const parsed = messageReceive.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (!ACTOR_TYPES.includes(ctx.actor.type)) throw new CommandError('forbidden');
  const accountId = ctx.accountId;

  const [lead] = await tx
    .select({ id: leads.id, stage: leads.stage })
    .from(leads)
    .where(and(eq(leads.id, parsed.lead_id), eq(leads.accountId, accountId)))
    .limit(1);
  if (!lead) throw new CommandError('invalid_input', 'lead not found');
  if (lead.stage === 'trash') throw new CommandError('invalid_input', 'lead is trashed');

  const session = await loadOrCreateSession(tx, {
    accountId,
    leadId: lead.id,
    channel: parsed.channel,
  });
  const cap = session.meta.max_body_chars;
  if (cap !== undefined && parsed.body.length > cap) {
    throw new CommandError('invalid_input', 'body exceeds the channel limit');
  }

  if (parsed.transport_message_id) {
    const [stored] = await tx
      .select({ id: messages.id })
      .from(messages)
      .where(and(
        eq(messages.accountId, accountId),
        eq(messages.conversationId, session.id),
        eq(messages.transportMessageId, parsed.transport_message_id),
      ))
      .limit(1);
    // A transport retry must not store the same inbound twice.
    if (stored) return { output: { message_id: stored.id, conversation_id: session.id }, events: [] };
  }

  const now = new Date();
  const messageId = newId();
  const requestedOut = OPT_OUT_INTENT.test(parsed.body) && session.optOutRequestedAt === null;
  await tx.insert(messages).values({
    id: messageId,
    accountId,
    conversationId: session.id,
    direction: 'inbound',
    body: parsed.body,
    status: 'received',
    transportMessageId: parsed.transport_message_id ?? null,
    sentBy: ctx.actor,
    createdAt: now,
    updatedAt: now,
  });
  await tx.update(conversations)
    .set({
      lastInboundAt: now,
      updatedAt: now,
      ...(requestedOut ? { optOutRequestedAt: now } : {}),
    })
    .where(and(eq(conversations.id, session.id), eq(conversations.accountId, accountId)));

  const events: EmittedEvent[] = [{
    type: 'temari.message.received.v1',
    accountId,
    subject: `lead/${lead.id}`,
    data: { lead_id: lead.id, conversation_id: session.id, message_id: messageId },
  }];
  if (requestedOut) {
    events.push({
      type: 'temari.lead.opt_out_requested.v1',
      accountId,
      subject: `lead/${lead.id}`,
      data: { lead_id: lead.id, conversation_id: session.id, message_id: messageId },
    });
  }

  return { output: { message_id: messageId, conversation_id: session.id }, events };
};
