import { messageReply, type ChannelRoute, type MessageChannel } from '@temari/contracts';
import { and, desc, eq } from 'drizzle-orm';
import { latestOptOutRequestedAt, loadOrCreateSession } from '../conversations/conversation.ts';
import { readChannelRoute } from '../conversations/route.ts';
import { leads, messages } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import { moveLeadStage, type Stage } from '../leads/stage.ts';
import type { EmittedEvent, Handler } from '../pipeline.ts';

const ACTOR_TYPES = ['user', 'api_key', 'assistant'];

export const messageReplyHandler: Handler = async (tx, input, ctx) => {
  const parsed = messageReply.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (!ACTOR_TYPES.includes(ctx.actor.type)) throw new CommandError('forbidden');
  const accountId = ctx.accountId;
  const automated = ctx.actor.type === 'assistant';

  const [lead] = await tx
    .select({
      id: leads.id,
      stage: leads.stage,
      assistantState: leads.assistantState,
      replyUntil: leads.replyUntil,
    })
    .from(leads)
    .where(and(eq(leads.id, parsed.lead_id), eq(leads.accountId, accountId)))
    .limit(1)
    .for('update');
  if (!lead) throw new CommandError('invalid_input', 'lead not found');
  // One gate for every send: an opt-out blocks all of them, a human must run lead.opt_in.
  if (lead.assistantState === 'opted_out') throw new CommandError('forbidden', 'lead opted out');
  if (automated && lead.stage === 'trash') {
    throw new CommandError('forbidden', 'lead is trashed');
  }
  if (automated && lead.stage === 'discarded') {
    throw new CommandError('forbidden', 'lead is discarded');
  }
  if (automated && await latestOptOutRequestedAt(tx, { accountId, leadId: lead.id })) {
    throw new CommandError('forbidden', 'opt_out_pending');
  }

  const session = await loadOrCreateSession(tx, {
    accountId,
    leadId: lead.id,
    channel: parsed.channel ?? 'internal',
  });
  // The reply leaves on the channel the lead last wrote on: one session per lead.
  const [lastInbound] = await tx
    .select({ channel: messages.channel, meta: messages.meta })
    .from(messages)
    .where(and(
      eq(messages.accountId, accountId),
      eq(messages.conversationId, session.id),
      eq(messages.direction, 'inbound'),
    ))
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(1);
  const channel = parsed.channel
    ?? (lastInbound?.channel as MessageChannel | undefined)
    ?? (session.channel as MessageChannel);
  if (parsed.channel && lastInbound && parsed.channel !== lastInbound.channel) {
    throw new CommandError('invalid_input', 'channel does not match the lead channel');
  }
  const cap = session.meta.max_body_chars;
  if (cap !== undefined && parsed.body.length > cap) {
    throw new CommandError('invalid_input', 'body exceeds the channel limit');
  }

  const now = new Date();
  // shortcut: the model runs before the window gate (one wasted call per due run on a closed window), add an early worker check if cost shows up.
  if (automated && lead.replyUntil !== null && lead.replyUntil.getTime() <= now.getTime()) {
    return {
      output: { conversation_id: session.id, withheld: true },
      events: [{
        type: 'temari.message.withheld.v1',
        accountId,
        subject: `lead/${lead.id}`,
        data: {
          lead_id: lead.id,
          reason: 'window_closed',
          reply_until: lead.replyUntil.toISOString(),
          body: parsed.body,
        },
      }],
    };
  }

  const messageId = newId();
  // The owned channel delivers on write; a transport queues and the worker delivers.
  const status = channel === 'internal' ? 'sent' : 'queued';
  // Host tags ride the latest inbound of the owned channel; a transport brings its own.
  const externalMeta = channel === 'internal'
    ? {
      ...(lastInbound?.meta.external_source !== undefined
        ? { external_source: lastInbound.meta.external_source }
        : {}),
      ...(lastInbound?.meta.external_channel !== undefined
        ? { external_channel: lastInbound.meta.external_channel }
        : {}),
    }
    : {};
  await tx.insert(messages).values({
    id: messageId,
    accountId,
    conversationId: session.id,
    direction: 'outbound',
    channel,
    body: parsed.body,
    status,
    meta: {
      ...(parsed.reply_to_message_id
        ? { reply_to_message_id: parsed.reply_to_message_id }
        : {}),
      ...externalMeta,
    },
    sentBy: ctx.actor,
    createdAt: now,
    updatedAt: now,
  });

  // A delivered first contact is what moves the funnel, so only the owned channel
  // (delivered on write) moves it here; an external reply waits for `message.delivery`.
  const events: EmittedEvent[] = channel === 'internal' && lead.stage === 'new'
    ? await moveLeadStage(tx, {
      accountId,
      leadId: lead.id,
      from: lead.stage as Stage,
      to: 'contacted',
      now,
    })
    : [];

  if (channel === 'internal') {
    events.push({
      type: 'temari.message.sent.v1',
      accountId,
      subject: `lead/${lead.id}`,
      data: {
        lead_id: lead.id,
        conversation_id: session.id,
        message_id: messageId,
        channel,
        status: 'sent',
        body: parsed.body,
        ...externalMeta,
      },
    });
  } else {
    // The route is captured here, in the same transaction as the queued write: a later
    // inbound on another channel must not change where this reply goes.
    // Per field: a legacy string route stores only the thread ref, so the address and
    // connection still come from the session instead of being dropped by the fallback.
    const storedRoute = readChannelRoute(session.meta, channel);
    const route: ChannelRoute = {
      connection_id: storedRoute?.connection_id ?? session.connectionId,
      address: storedRoute?.address ?? session.leadAddress,
      transport_ref: storedRoute?.transport_ref ?? null,
    };
    events.push({
      type: 'temari.message.outbound_requested.v1',
      accountId,
      subject: `message/${messageId}`,
      lane: route.connection_id ? `send:${route.connection_id}` : undefined,
      data: {
        lead_id: lead.id,
        conversation_id: session.id,
        message_id: messageId,
        channel,
        connection_id: route.connection_id,
        address: route.address,
        transport_ref: route.transport_ref,
      },
    });
  }

  return { output: { message_id: messageId, conversation_id: session.id }, events };
};
