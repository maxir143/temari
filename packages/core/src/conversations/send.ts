import type {
  Actor,
  MediaLink,
  MessageCategory,
  MessageChannel,
  MessageMeta,
  MessageService,
} from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { leads, messages } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import type { EmittedEvent, Tx } from '../pipeline.ts';
import { latestOptOutRequestedAt } from './conversation.ts';

export type SendGateLead = {
  id: string;
  stage: string;
  assistantState: string;
  replyUntil: Date | null;
};

/** One gate for every send: opt-out first, then the automated-only checks. */
export async function lockSendGate(
  tx: Tx,
  input: { accountId: string; leadId: string; actorType: Actor['type'] },
): Promise<{ lead: SendGateLead; automated: boolean }> {
  const automated = input.actorType === 'assistant';
  const [lead] = await tx
    .select({
      id: leads.id,
      stage: leads.stage,
      assistantState: leads.assistantState,
      replyUntil: leads.replyUntil,
    })
    .from(leads)
    .where(and(eq(leads.id, input.leadId), eq(leads.accountId, input.accountId)))
    .limit(1)
    .for('update');
  if (!lead) throw new CommandError('invalid_input', 'lead not found');
  if (lead.assistantState === 'opted_out') throw new CommandError('forbidden', 'lead opted out');
  if (automated && lead.stage === 'trash') {
    throw new CommandError('forbidden', 'lead is trashed');
  }
  if (automated && lead.stage === 'discarded') {
    throw new CommandError('forbidden', 'lead is discarded');
  }
  if (automated && await latestOptOutRequestedAt(tx, { accountId: input.accountId, leadId: lead.id })) {
    throw new CommandError('forbidden', 'opt_out_pending');
  }
  return { lead, automated };
}

export function closedWindowEvent(input: {
  accountId: string;
  leadId: string;
  replyUntil: Date;
  body: string;
  attachments: MediaLink[];
  channel: MessageChannel;
  service: MessageService | null;
  category: MessageCategory | null;
  activityId: string | null;
}): EmittedEvent {
  return {
    type: 'temari.message.withheld.v1',
    accountId: input.accountId,
    subject: `lead/${input.leadId}`,
    data: {
      lead_id: input.leadId,
      reason: 'window_closed',
      reply_until: input.replyUntil.toISOString(),
      body: input.body,
      attachments: input.attachments,
      channel: input.channel,
      service: input.service,
      category: input.category,
      activity_id: input.activityId,
      ref_source: null,
      ref_id: null,
    },
  };
}

/** The stored message an outbound answers, in the same conversation; null when none. */
async function answeredMessage(
  tx: Tx,
  input: { accountId: string; conversationId: string; messageId: string | undefined },
): Promise<{ message_id: string; ref_source: string | null; ref_id: string | null } | null> {
  if (input.messageId === undefined) return null;
  const [target] = await tx
    .select({ id: messages.id, refSource: messages.refSource, refId: messages.refId })
    .from(messages)
    .where(and(
      eq(messages.accountId, input.accountId),
      eq(messages.conversationId, input.conversationId),
      eq(messages.id, input.messageId),
    ))
    .limit(1);
  return target ? { message_id: target.id, ref_source: target.refSource, ref_id: target.refId } : null;
}

/** Stores an outbound message queued and asks the host to deliver it. */
export async function queueOutbound(
  tx: Tx,
  input: {
    accountId: string;
    leadId: string;
    conversationId: string;
    channel: MessageChannel;
    service: MessageService | null;
    body: string;
    attachments?: MediaLink[];
    meta: MessageMeta;
    actor: Actor;
    address: string | null;
    transportRef: string | null;
    category: MessageCategory | null;
    activityId: string | null;
  },
): Promise<{ output: { message_id: string; conversation_id: string }; events: EmittedEvent[] }> {
  const messageId = newId();
  const now = new Date();
  const attachments = input.attachments ?? [];
  const replyTo = await answeredMessage(tx, {
    accountId: input.accountId,
    conversationId: input.conversationId,
    messageId: input.meta.reply_to_message_id,
  });
  await tx.insert(messages).values({
    id: messageId,
    accountId: input.accountId,
    conversationId: input.conversationId,
    direction: 'outbound',
    channel: input.channel,
    service: input.service,
    body: input.body,
    attachments,
    status: 'queued',
    category: input.category,
    meta: input.meta,
    sentBy: input.actor,
    createdAt: now,
    updatedAt: now,
  });
  return {
    output: { message_id: messageId, conversation_id: input.conversationId },
    events: [{
      type: 'temari.message.delivery_requested.v1',
      accountId: input.accountId,
      subject: `lead/${input.leadId}`,
      data: {
        lead_id: input.leadId,
        conversation_id: input.conversationId,
        message_id: messageId,
        channel: input.channel,
        service: input.service,
        body: input.body,
        ref_source: null,
        ref_id: null,
        address: input.address,
        transport_ref: input.transportRef,
        ...(input.meta.subject === undefined ? {} : { subject: input.meta.subject }),
        attachments,
        category: input.category,
        activity_id: input.activityId,
        reply_to: replyTo,
      },
    }],
  };
}
