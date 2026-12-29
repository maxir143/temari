import {
  MessageMeta,
  messageReply,
  type MessageCategory,
  type MessageChannel,
  type MessageService,
} from '@temari/contracts';
import { and, desc, eq } from 'drizzle-orm';
import { latestOptOutRequestedAt, loadOrCreateSession } from '../conversations/conversation.ts';
import { readChannelRoute } from '../conversations/route.ts';
import { closedWindowEvent, lockSendGate, queueOutbound } from '../conversations/send.ts';
import { leads, messages } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { CommandContext, Handler, Tx } from '../pipeline.ts';
import { loadReplyAnchor } from '../assistant/context.ts';
import { applyHumanSendPolicy } from './human-send-policy.ts';

const ACTOR_TYPES = ['api_key', 'operator', 'assistant'];

/** Shared lease and active-lead anchor check, run under the lead row lock. */
export function checkLeadAnchor(
  lead: { assistantRunId: string | null; stage: string; assistantState: string },
  anchor: NonNullable<CommandContext['anchor']>,
): void {
  if (anchor.runId !== undefined && lead.assistantRunId !== anchor.runId) {
    throw new CommandError('conflict', 'lease_lost');
  }
  if (
    lead.stage === 'trash'
    || lead.stage === 'discarded'
    || lead.assistantState === 'opted_out'
    || (anchor.requireActive === true && lead.assistantState !== 'active')
  ) {
    throw new CommandError('conflict', 'lead_not_active');
  }
}

/** Full reply-anchor check, run once under the lead lock before the first write. */
export async function checkReplyAnchor(
  tx: Tx,
  accountId: string,
  lead: { id: string; assistantRunId: string | null; stage: string; assistantState: string },
  anchor: NonNullable<CommandContext['anchor']>,
): Promise<void> {
  checkLeadAnchor(lead, anchor);
  if (await latestOptOutRequestedAt(tx, { accountId, leadId: lead.id })) {
    throw new CommandError('conflict', 'opt_out_pending');
  }
  const replyAnchor = await loadReplyAnchor(tx, accountId, lead.id, {
    ...(anchor.unansweredInboundId === undefined
      ? {}
      : { inboundId: anchor.unansweredInboundId }),
  });
  if (anchor.inboundId !== undefined && replyAnchor.newestInboundId !== anchor.inboundId) {
    throw new CommandError('conflict', 'reply_anchor_changed');
  }
  // An edit of a lead message after the reply was built makes that reply stale.
  if (
    anchor.leadEditedAt !== undefined
    && (anchor.leadEditedAt?.getTime() ?? null) !== (replyAnchor.leadEditedAt?.getTime() ?? null)
  ) {
    throw new CommandError('conflict', 'reply_anchor_changed');
  }
  if (
    anchor.newestMessageId !== undefined
    && replyAnchor.newestMessageId !== anchor.newestMessageId
  ) {
    throw new CommandError('conflict', 'message_anchor_changed');
  }
  if (anchor.unansweredInboundId !== undefined && replyAnchor.answeredInbound) {
    throw new CommandError('conflict', 'reply_answered');
  }
}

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
  const meta = MessageMeta.safeParse({
    ...(parsed.reply_to_message_id ? { reply_to_message_id: parsed.reply_to_message_id } : {}),
    ...(automation?.offeredTimes?.length ? { offered_times: automation.offeredTimes } : {}),
  });
  if (!meta.success) {
    throw new CommandError('invalid_input', 'Invalid message meta', meta.error.issues);
  }

  // The anchor recheck runs under the same lead lock as the store and before the
  // send gate, so its stable reasons replace gate errors that would retry for nothing.
  const [lockedLead] = await tx
    .select({
      id: leads.id,
      stage: leads.stage,
      assistantState: leads.assistantState,
      assistantRunId: leads.assistantRunId,
    })
    .from(leads)
    .where(and(eq(leads.id, parsed.lead_id), eq(leads.accountId, accountId)))
    .limit(1)
    .for('update');
  if (!lockedLead) throw new CommandError('invalid_input', 'lead not found');

  // Internal guard, in the same transaction and under the lead lock as the store:
  // an inbound that commits before this send changes the anchor, one after waits
  // on the lead lock and sees the stored reply as answered.
  if (ctx.anchor !== undefined) {
    await checkReplyAnchor(tx, accountId, lockedLead, ctx.anchor);
  }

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

  // A human send to an active lead stops the assistant or is refused first; every
  // validation above already passed, so a refused send never stops anything.
  const handoffEvents = await applyHumanSendPolicy(tx, {
    accountId,
    leadId: lead.id,
    assistantState: lockedLead.assistantState,
    actorType: ctx.actor.type,
    session,
  });

  // The route is captured here, in the same transaction as the queued write: a later
  // inbound on another pair must not change where this reply goes.
  const storedRoute = readChannelRoute(session.meta, channel, service);
  const sent = await queueOutbound(tx, {
    accountId,
    leadId: lead.id,
    conversationId: session.id,
    channel,
    service,
    body,
    attachments: parsed.attachments ?? [],
    meta: meta.data,
    actor: ctx.actor,
    address: storedRoute?.address ?? null,
    transportRef: storedRoute?.transport_ref ?? null,
    category,
    activityId,
  });
  return {
    output: sent.output,
    events: [...sent.events, ...handoffEvents],
  };
};
