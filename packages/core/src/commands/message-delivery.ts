import { messageDelivery, type MessageStatus } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { conversations, leads, messages } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { moveLeadStage, type Stage } from '../leads/stage.ts';
import type { EmittedEvent, Handler } from '../pipeline.ts';

/** Delivery moves forward only: a host receipt never walks a message back. */
const RANK: Partial<Record<MessageStatus, number>> = {
  queued: 0,
  sent: 1,
  delivered: 2,
  read: 3,
};

/**
 * A host receipt writes the message status on any outbound message. `failed` is
 * reachable from every status and is terminal; nothing else moves backwards.
 */
export const messageDeliveryHandler: Handler = async (tx, input, ctx) => {
  const parsed = messageDelivery.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  const accountId = ctx.accountId;

  // Lock order: the lead first, then the message, like `message.reply` and `lead.opt_out`
  // (leads -> conversations -> messages). Taking the message first would deadlock against
  // an opt-out that already holds the lead row and is failing the queued message.
  const [located] = await tx
    .select({ leadId: conversations.leadId })
    .from(messages)
    .innerJoin(conversations, and(
      eq(conversations.id, messages.conversationId),
      eq(conversations.accountId, messages.accountId),
    ))
    .where(and(eq(messages.id, parsed.message_id), eq(messages.accountId, accountId)))
    .limit(1);
  if (!located) throw new CommandError('invalid_input', 'message not found');

  const [lead] = await tx
    .select({ stage: leads.stage })
    .from(leads)
    .where(and(eq(leads.id, located.leadId), eq(leads.accountId, accountId)))
    .limit(1)
    .for('update');
  if (!lead) throw new CommandError('invalid_input', 'message not found');

  // Fresh read under the locks: an opt-out may have failed the message before we got here.
  const [stored] = await tx
    .select({
      id: messages.id,
      status: messages.status,
      channel: messages.channel,
      service: messages.service,
      direction: messages.direction,
      conversationId: messages.conversationId,
      refSource: messages.refSource,
      refId: messages.refId,
      category: messages.category,
    })
    .from(messages)
    .where(and(eq(messages.id, parsed.message_id), eq(messages.accountId, accountId)))
    .limit(1)
    .for('update');
  if (!stored) throw new CommandError('invalid_input', 'message not found');
  if (stored.direction !== 'outbound') throw new CommandError('invalid_input', 'message is inbound');
  if (stored.status === parsed.status) {
    // A repeated status still carries the host's ref the first receipt lacked; no event.
    if (parsed.ref_source !== undefined && parsed.ref_id !== undefined && stored.refSource === null) {
      await tx.update(messages)
        .set({ refSource: parsed.ref_source, refId: parsed.ref_id, updatedAt: new Date() })
        .where(and(eq(messages.id, stored.id), eq(messages.accountId, accountId)));
    }
    return { output: { message_id: stored.id, status: stored.status }, events: [] };
  }

  const current = RANK[stored.status as MessageStatus];
  const target = RANK[parsed.status];
  // A cancelled message stays cancelled: a late receipt must not resurrect it.
  const backward = stored.status === 'failed'
    || (parsed.status !== 'failed'
      && current !== undefined
      && target !== undefined
      && target <= current);
  if (backward) throw new CommandError('invalid_input', `cannot move ${stored.status} to ${parsed.status}`);

  const now = new Date();
  await tx.update(messages)
    .set({
      status: parsed.status,
      ...(parsed.ref_source !== undefined && parsed.ref_id !== undefined
        ? { refSource: parsed.ref_source, refId: parsed.ref_id }
        : {}),
      // A message that reached the lead is not a failed one: drop the old reason.
      error: parsed.status === 'failed' ? (parsed.error ?? 'delivery failed') : null,
      updatedAt: now,
    })
    .where(and(eq(messages.id, stored.id), eq(messages.accountId, accountId)));

  const refSource = parsed.ref_source ?? stored.refSource;
  const refId = parsed.ref_id ?? stored.refId;
  const base = {
    accountId,
    subject: `lead/${located.leadId}`,
    data: {
      lead_id: located.leadId,
      conversation_id: stored.conversationId,
      message_id: stored.id,
      channel: stored.channel,
      service: stored.service,
      ref_source: refSource,
      ref_id: refId,
      category: stored.category,
    },
  };
  const events: EmittedEvent[] = [];
  // First successful delivery is what moves the funnel: a queued or failed reply
  // proves nothing reached the lead, whichever channel carried it. A read one did.
  if (parsed.status === 'sent' || parsed.status === 'delivered' || parsed.status === 'read') {
    if (lead.stage === 'new') {
      events.push(...await moveLeadStage(tx, {
        accountId,
        leadId: located.leadId,
        from: lead.stage as Stage,
        to: 'contacted',
        now,
      }));
    }
  }
  if (parsed.status === 'sent' || parsed.status === 'delivered') {
    events.push({
      type: 'temari.message.sent.v1',
      ...base,
      data: {
        ...base.data,
        status: parsed.status,
      },
    });
  } else if (parsed.status === 'failed') {
    events.push({
      type: 'temari.message.failed.v1',
      ...base,
      data: { ...base.data, error: parsed.error ?? 'delivery failed' },
    });
  }

  return { output: { message_id: stored.id, status: parsed.status }, events };
};
