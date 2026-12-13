import { messageReceive, type ConversationMeta } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { conversations, leads, messages } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import type { CommandContext, EmittedEvent, Tx } from '../pipeline.ts';
import { loadOrCreateSession } from './conversation.ts';

type Input = ReturnType<typeof messageReceive.input.parse>;
type Result = {
  output: { message_id: string; conversation_id: string };
  events: EmittedEvent[];
};

const ACTOR_TYPES = ['user', 'api_key', 'system'];

/**
 * An opt-out keyword is an intent, not an opt-out: only a human or the agent may
 * execute `lead.opt_out`, so the session carries the pending request instead.
 */
const OPT_OUT_INTENT = /\b(baja|bajas|no me escriban|no molestar|no contactar|stop|unsubscribe)\b/iu;

/** Every inbound goes through here, whether a transport resolved the lead or a human typed it. */
export async function receiveMessage(
  tx: Tx,
  parsed: Input,
  ctx: CommandContext,
): Promise<Result> {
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
    channel: parsed.channel,
    body: parsed.body,
    status: 'received',
    transportMessageId: parsed.transport_message_id ?? null,
    sentBy: ctx.actor,
    createdAt: now,
    updatedAt: now,
  });

  // The session keeps the first connection, address and thread it saw; later ones do not rewrite it.
  const patch: Partial<typeof conversations.$inferInsert> = { lastInboundAt: now, updatedAt: now };
  if (requestedOut) patch.optOutRequestedAt = now;
  if (!session.connectionId && parsed.connection_id) patch.connectionId = parsed.connection_id;
  if (!session.leadAddress && parsed.lead_address) patch.leadAddress = parsed.lead_address;
  if (parsed.transport_ref && !session.meta.transport?.[parsed.channel as 'whatsapp' | 'sms' | 'email']) {
    const transport: ConversationMeta['transport'] = {
      ...session.meta.transport,
      [parsed.channel]: parsed.transport_ref,
    };
    patch.meta = { ...session.meta, transport };
  }
  await tx.update(conversations)
    .set(patch)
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
}
