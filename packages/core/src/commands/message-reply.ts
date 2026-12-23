import {
  messageReply,
  type MessageCategory,
  type MessageChannel,
  type MessageService,
} from '@temari/contracts';
import { and, desc, eq } from 'drizzle-orm';
import { loadOrCreateSession } from '../conversations/conversation.ts';
import { readChannelRoute } from '../conversations/route.ts';
import { closedWindowEvent, lockSendGate, queueOutbound } from '../conversations/send.ts';
import { messages } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

const ACTOR_TYPES = ['api_key', 'operator', 'assistant'];

export const messageReplyHandler: Handler = async (tx, input, ctx) => {
  const parsed = messageReply.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (!ACTOR_TYPES.includes(ctx.actor.type)) throw new CommandError('forbidden');
  const accountId = ctx.accountId;
  // Our code sets the category, never the model or a caller: an automated send
  // takes it from the run context, any other actor stays null even with automation.
  const automation = ctx.actor.type === 'assistant' ? ctx.automation : undefined;
  const category: MessageCategory | null = ctx.actor.type === 'assistant'
    ? (automation?.category ?? 'reply')
    : null;
  const activityId = automation?.activityId ?? null;

  const { lead, automated } = await lockSendGate(tx, {
    accountId,
    leadId: parsed.lead_id,
    actorType: ctx.actor.type,
  });

  const session = await loadOrCreateSession(tx, {
    accountId,
    leadId: lead.id,
    channel: parsed.channel ?? 'chat',
    service: parsed.service ?? null,
  });
  // The reply leaves on the channel and service pair the lead last wrote on: one
  // session per lead. An explicit pair that differs from it is refused.
  const [lastInbound] = await tx
    .select({ channel: messages.channel, service: messages.service })
    .from(messages)
    .where(and(
      eq(messages.accountId, accountId),
      eq(messages.conversationId, session.id),
      eq(messages.direction, 'inbound'),
      eq(messages.logged, false),
    ))
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(1);
  if (parsed.channel !== undefined && lastInbound && parsed.channel !== lastInbound.channel) {
    throw new CommandError('invalid_input', 'channel does not match the lead channel');
  }
  if (parsed.service !== undefined && lastInbound && parsed.service !== lastInbound.service) {
    throw new CommandError('invalid_input', 'service does not match the lead service');
  }
  const channel = parsed.channel
    ?? (lastInbound?.channel as MessageChannel | undefined)
    ?? (session.channel as MessageChannel);
  const service = parsed.service !== undefined
    ? parsed.service
    : (lastInbound
      ? lastInbound.service
      : channel === session.channel
        ? session.service
        : null) as MessageService | null;
  const cap = session.meta.max_body_chars;
  const body = parsed.body ?? '';
  if (cap !== undefined && body.length > cap) {
    throw new CommandError('invalid_input', 'body exceeds the channel limit');
  }

  const now = new Date();
  // shortcut: the model runs before the window gate (one wasted call per due run on a closed window), add an early worker check if cost shows up.
  if (automated && lead.replyUntil !== null && lead.replyUntil.getTime() <= now.getTime()) {
    return {
      output: { conversation_id: session.id, withheld: true },
      events: [closedWindowEvent({
        accountId,
        leadId: lead.id,
        replyUntil: lead.replyUntil,
        body,
        attachments: parsed.attachments ?? [],
        channel,
        service,
        category,
        activityId,
      })],
    };
  }

  // The route is captured here, in the same transaction as the queued write: a later
  // inbound on another pair must not change where this reply goes.
  const storedRoute = readChannelRoute(session.meta, channel, service);
  return queueOutbound(tx, {
    accountId,
    leadId: lead.id,
    conversationId: session.id,
    channel,
    service,
    body,
    attachments: parsed.attachments ?? [],
    meta: parsed.reply_to_message_id
      ? { reply_to_message_id: parsed.reply_to_message_id }
      : {},
    actor: ctx.actor,
    address: storedRoute?.address ?? null,
    transportRef: storedRoute?.transport_ref ?? null,
    category,
    activityId,
  });
};
