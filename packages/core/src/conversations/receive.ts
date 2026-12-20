import { messageReceive, type ChannelRoute, type MessageChannel } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { accounts, connections, conversations, leads, messages } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { cleanMetadata } from '../metadata.ts';
import { newId } from '../ids.ts';
import type { CommandContext, EmittedEvent, Tx } from '../pipeline.ts';
import { channelContactKind, normalizeContactAddress } from './address.ts';
import { loadOrCreateSession } from './conversation.ts';
import { readChannelRoute, withChannelRoute } from './route.ts';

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

/** A caller-supplied connection may only be one this account owns, active, on that channel. */
async function checkConnection(
  tx: Tx,
  input: { accountId: string; channel: MessageChannel; connectionId: string },
): Promise<void> {
  if (input.channel === 'internal') {
    throw new CommandError('invalid_input', 'the owned channel carries no connection');
  }
  const [connection] = await tx
    .select({ source: connections.source, status: connections.status })
    .from(connections)
    .where(and(
      eq(connections.id, input.connectionId),
      eq(connections.accountId, input.accountId),
    ))
    .limit(1);
  if (!connection) throw new CommandError('invalid_input', 'connection not found');
  if (connection.status !== 'active') throw new CommandError('invalid_input', 'connection is disabled');
  if (connection.source !== input.channel) {
    throw new CommandError('invalid_input', 'connection does not carry this channel');
  }
}

/** The route's address is the normalized one, so a sender gets what the contact match used. */
async function normalizeAddress(
  tx: Tx,
  input: { accountId: string; channel: MessageChannel; address: string },
): Promise<string | null> {
  const kind = channelContactKind(input.channel);
  if (!kind) return null;
  const [account] = await tx
    .select({ country: accounts.country })
    .from(accounts)
    .where(eq(accounts.id, input.accountId))
    .limit(1);
  if (!account) return null;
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
      refSource: leads.refSource,
      refId: leads.refId,
    })
    .from(leads)
    .where(and(eq(leads.id, parsed.lead_id), eq(leads.accountId, accountId)))
    .limit(1);
  if (!lead) throw new CommandError('invalid_input', 'lead not found');
  if (lead.stage === 'trash') {
    throw new CommandError('invalid_input', 'lead is trashed');
  }
  if (parsed.connection_id) {
    await checkConnection(tx, { accountId, channel: parsed.channel, connectionId: parsed.connection_id });
  }

  const session = await loadOrCreateSession(tx, {
    accountId,
    leadId: lead.id,
    channel: parsed.channel,
  });
  // A reply falls back to the session's connection and address, which may belong to a
  // different channel: an external inbound with no route of its own would make it borrow one.
  if (parsed.channel !== 'internal' && !parsed.connection_id && !parsed.lead_address) {
    const current = readChannelRoute(session.meta, parsed.channel);
    if (!current?.connection_id && !current?.address) {
      throw new CommandError('invalid_input', 'external inbound needs a connection or an address');
    }
  }
  const cap = session.meta.max_body_chars;
  if (cap !== undefined && parsed.body.length > cap) {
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
  const requestedOut = OPT_OUT_INTENT.test(parsed.body) && session.optOutRequestedAt === null;
  await tx.insert(messages).values({
    id: messageId,
    accountId,
    conversationId: session.id,
    direction: 'inbound',
    channel: parsed.channel,
    body: parsed.body,
    status: 'received',
    metadata: cleanMetadata(parsed.metadata),
    refSource: parsed.ref_source ?? null,
    refId: parsed.ref_id ?? null,
    sentBy: ctx.actor,
    createdAt: now,
    updatedAt: now,
  });

  // The session keeps the first connection and address it saw; the route is per channel.
  const patch: Partial<typeof conversations.$inferInsert> = { lastInboundAt: now, updatedAt: now };
  if (requestedOut) patch.optOutRequestedAt = now;
  if (!session.connectionId && parsed.connection_id) patch.connectionId = parsed.connection_id;
  if (!session.leadAddress && parsed.lead_address) patch.leadAddress = parsed.lead_address;
  if (parsed.channel !== 'internal') {
    const current = readChannelRoute(session.meta, parsed.channel);
    const address = parsed.lead_address
      ? await normalizeAddress(tx, { accountId, channel: parsed.channel, address: parsed.lead_address })
      : null;
    const route: ChannelRoute = {
      connection_id: parsed.connection_id ?? current?.connection_id ?? null,
      address: address ?? current?.address ?? null,
      transport_ref: parsed.transport_ref ?? current?.transport_ref ?? null,
    };
    patch.meta = withChannelRoute(session.meta, parsed.channel, route);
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

  return {
    output: { message_id: messageId, conversation_id: session.id, created: true },
    events,
    created: true,
  };
}
