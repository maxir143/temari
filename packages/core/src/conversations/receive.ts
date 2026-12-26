import { messageReceive, type ChannelRoute, type MessageChannel } from '@temari/contracts';
import { and, desc, eq } from 'drizzle-orm';
import { accounts, conversations, leads, messages, outbox } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { cleanMetadata } from '../metadata.ts';
import { newId } from '../ids.ts';
import { moveLeadStage } from '../leads/stage.ts';
import type { CommandContext, EmittedEvent, Tx } from '../pipeline.ts';
import { channelContactKind, normalizeContactAddress } from './address.ts';
import { loadOrCreateSession } from './conversation.ts';
import { isOwnedPair, readChannelRoute, withChannelRoute } from './route.ts';

type Input = ReturnType<typeof messageReceive.input.parse>;
type Result = {
  output: { message_id: string; conversation_id: string; created: boolean };
  events: EmittedEvent[];
  created: boolean;
};

const ACTOR_TYPES = ['api_key', 'operator', 'system'];

/**
 * An opt-out keyword is an intent, not an opt-out: only a human or the agent may
 * execute `lead.opt_out`, so the session carries the pending request instead.
 */
const OPT_OUT_INTENT = /\b(baja|bajas|no me escriban|no molestar|no contactar|stop|unsubscribe)\b/iu;

/** True when the newest stage move of the lead was an assistant discard. */
async function discardedByAssistant(tx: Tx, accountId: string, leadId: string): Promise<boolean> {
  const [last] = await tx
    .select({ envelope: outbox.envelope })
    .from(outbox)
    .where(and(
      eq(outbox.accountId, accountId),
      eq(outbox.type, 'temari.lead.stage_changed.v1'),
      eq(outbox.subject, `lead/${leadId}`),
    ))
    .orderBy(desc(outbox.createdAt), desc(outbox.id))
    .limit(1);
  if (!last) return false;
  const data = last.envelope.data as { to?: unknown };
  return data.to === 'discarded' && last.envelope.temariactor.type === 'assistant';
}

/** Email and voice normalize like contacts; chat keeps its address exactly as sent. */
async function normalizeAddress(
  tx: Tx,
  input: { accountId: string; channel: MessageChannel; address: string },
): Promise<string> {
  const kind = channelContactKind(input.channel);
  if (!kind) return input.address;
  const [account] = await tx
    .select({ country: accounts.country })
    .from(accounts)
    .where(eq(accounts.id, input.accountId))
    .limit(1);
  if (!account) return input.address;
  return normalizeContactAddress(kind, input.address, account.country) ?? input.address;
}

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
    .select({
      id: leads.id,
      stage: leads.stage,
      assistantState: leads.assistantState,
      refSource: leads.refSource,
      refId: leads.refId,
    })
    .from(leads)
    .where(and(eq(leads.id, parsed.lead_id), eq(leads.accountId, accountId)))
    .limit(1)
    .for('update');
  if (!lead) throw new CommandError('invalid_input', 'lead not found');
  if (lead.stage === 'trash') {
    throw new CommandError('invalid_input', 'lead is trashed');
  }

  const service = parsed.service ?? null;
  const owned = isOwnedPair(parsed.channel, service);
  const session = await loadOrCreateSession(tx, {
    accountId,
    leadId: lead.id,
    channel: parsed.channel,
    service,
  });
  // A reply falls back to the session's address, which may belong to a different
  // pair: an external inbound with no route of its own would make it borrow one.
  if (!owned && !parsed.lead_address) {
    const current = readChannelRoute(session.meta, parsed.channel, service);
    if (!current?.address) {
      throw new CommandError('invalid_input', 'external inbound needs an address');
    }
  }
  const cap = session.meta.max_body_chars;
  const body = parsed.body ?? '';
  const attachments = parsed.attachments ?? [];
  if (cap !== undefined && body.length > cap) {
    throw new CommandError('invalid_input', 'body exceeds the channel limit');
  }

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
    // A transport retry must not store the same inbound twice.
    if (stored) {
      return {
        output: { message_id: stored.id, conversation_id: stored.conversationId, created: false },
        events: [],
        created: false,
      };
    }
  }

  if (parsed.reply_until !== undefined) {
    await tx.update(leads)
      .set({ replyUntil: new Date(parsed.reply_until) })
      .where(and(eq(leads.id, lead.id), eq(leads.accountId, accountId)));
  }

  const now = new Date();
  const messageId = newId();
  const requestedOut = OPT_OUT_INTENT.test(body) && session.optOutRequestedAt === null;
  await tx.insert(messages).values({
    id: messageId,
    accountId,
    conversationId: session.id,
    direction: 'inbound',
    channel: parsed.channel,
    service,
    body,
    attachments,
    status: 'received',
    metadata: cleanMetadata(parsed.metadata),
    refSource: parsed.ref_source ?? null,
    refId: parsed.ref_id ?? null,
    sentBy: ctx.actor,
    createdAt: now,
    updatedAt: now,
  });

  // The session keeps the first address it saw; the route is per channel. An inbound
  // ends any typing hold in the same transaction.
  const patch: Partial<typeof conversations.$inferInsert> = {
    lastInboundAt: now,
    typingUntil: null,
    updatedAt: now,
  };
  if (requestedOut) patch.optOutRequestedAt = now;
  if (!session.leadAddress && parsed.lead_address) patch.leadAddress = parsed.lead_address;
  const current = readChannelRoute(session.meta, parsed.channel, service);
  const address = parsed.lead_address
    ? await normalizeAddress(tx, { accountId, channel: parsed.channel, address: parsed.lead_address })
    : null;
  if (address !== null || current !== null) {
    const route: ChannelRoute = {
      address: address ?? current?.address ?? null,
      transport_ref: parsed.transport_ref ?? current?.transport_ref ?? null,
    };
    patch.meta = withChannelRoute(session.meta, parsed.channel, service, route);
  }
  await tx.update(conversations)
    .set(patch)
    .where(and(eq(conversations.id, session.id), eq(conversations.accountId, accountId)));

  const events: EmittedEvent[] = [{
    type: 'temari.message.received.v1',
    accountId,
    subject: `lead/${lead.id}`,
    data: {
      lead_id: lead.id,
      conversation_id: session.id,
      message_id: messageId,
      attachments,
      ref_source: parsed.ref_source ?? null,
      ref_id: parsed.ref_id ?? null,
    },
  }];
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
        message_id: messageId,
      },
    });
  }

  // Owner rule: a lead always gets an answer unless a person took over or asked to stop.
  if (
    lead.stage === 'discarded'
    && lead.assistantState === 'active'
    && !requestedOut
    && session.optOutRequestedAt === null
    && await discardedByAssistant(tx, accountId, lead.id)
  ) {
    events.push(...await moveLeadStage(tx, {
      accountId,
      leadId: lead.id,
      from: 'discarded',
      to: 'new',
    }));
  }

  return {
    output: { message_id: messageId, conversation_id: session.id, created: true },
    events,
    created: true,
  };
}
