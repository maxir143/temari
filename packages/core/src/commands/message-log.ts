import { messageLog } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { loadOrCreateSession } from '../conversations/conversation.ts';
import { leads, messages } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import { cleanMetadata } from '../metadata.ts';
import type { Handler } from '../pipeline.ts';

const ACTOR_TYPES = ['api_key', 'operator'] as const;

export const messageLogHandler: Handler = async (tx, input, ctx) => {
  const parsed = messageLog.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (!(ACTOR_TYPES as readonly string[]).includes(ctx.actor.type)) throw new CommandError('forbidden');
  const accountId = ctx.accountId;

  const [lead] = await tx
    .select({ id: leads.id })
    .from(leads)
    .where(and(eq(leads.id, parsed.lead_id), eq(leads.accountId, accountId)))
    .limit(1);
  if (!lead) throw new CommandError('invalid_input', 'lead not found');

  if (parsed.ref_source !== undefined && parsed.ref_id !== undefined) {
    const [stored] = await tx
      .select({ id: messages.id, conversationId: messages.conversationId })
      .from(messages)
      .where(and(
        eq(messages.accountId, accountId),
        eq(messages.refSource, parsed.ref_source),
        eq(messages.refId, parsed.ref_id),
      ))
      .limit(1);
    if (stored) {
      return {
        output: { message_id: stored.id, conversation_id: stored.conversationId, created: false },
        events: [],
      };
    }
  }

  const session = await loadOrCreateSession(tx, {
    accountId,
    leadId: lead.id,
    channel: 'chat',
  });
  const occurredAt = new Date(parsed.occurred_at);
  const messageId = newId();
  await tx.insert(messages).values({
    id: messageId,
    accountId,
    conversationId: session.id,
    direction: parsed.direction,
    channel: parsed.channel,
    service: parsed.service ?? null,
    body: parsed.body ?? '',
    attachments: parsed.attachments ?? [],
    status: parsed.direction === 'outbound' ? 'sent' : 'received',
    logged: true,
    meta: {
      ...(parsed.subject === undefined ? {} : { subject: parsed.subject }),
      ...(parsed.reply_to === undefined ? {} : { reply_to: parsed.reply_to }),
    },
    metadata: cleanMetadata(parsed.metadata),
    refSource: parsed.ref_source ?? null,
    refId: parsed.ref_id ?? null,
    sentBy: ctx.actor,
    createdAt: occurredAt,
    updatedAt: occurredAt,
  });

  return {
    output: { message_id: messageId, conversation_id: session.id, created: true },
    events: [],
  };
};
