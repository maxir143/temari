import { messageSendEmail, type ChannelRoute, type MessageService } from '@temari/contracts';
import { and, asc, desc, eq } from 'drizzle-orm';
import { loadOrCreateSession } from '../conversations/conversation.ts';
import { readChannelRoute } from '../conversations/route.ts';
import { closedWindowEvent, lockSendGate, queueOutbound } from '../conversations/send.ts';
import { leadContacts, messages } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

const ACTOR_TYPES = ['api_key', 'operator', 'assistant'] as const;

export const messageSendEmailHandler: Handler = async (tx, input, ctx) => {
  const parsed = messageSendEmail.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (!(ACTOR_TYPES as readonly string[]).includes(ctx.actor.type)) throw new CommandError('forbidden');
  const accountId = ctx.accountId;
  const category = ctx.actor.type === 'assistant' ? 'email' as const : null;

  const { lead, automated } = await lockSendGate(tx, {
    accountId,
    leadId: parsed.lead_id,
    actorType: ctx.actor.type,
  });

  const session = await loadOrCreateSession(tx, {
    accountId,
    leadId: lead.id,
    channel: 'chat',
  });
  // The newest email message whose route is stored picks the service to use; an
  // email without a service falls back to the pair with a null service.
  const recentEmail = await tx
    .select({ service: messages.service })
    .from(messages)
    .where(and(
      eq(messages.accountId, accountId),
      eq(messages.conversationId, session.id),
      eq(messages.channel, 'email'),
      eq(messages.logged, false),
    ))
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(50);
  let route: ChannelRoute | null = null;
  let service: MessageService | null = null;
  for (const row of recentEmail) {
    const candidate = readChannelRoute(session.meta, 'email', row.service);
    if (candidate) {
      route = candidate;
      service = row.service as MessageService | null;
      break;
    }
  }
  if (route === null) {
    const candidate = readChannelRoute(session.meta, 'email', null);
    if (candidate) route = candidate;
  }
  let address = route?.address ?? null;
  if (!address) {
    const [contact] = await tx
      .select({ value: leadContacts.value })
      .from(leadContacts)
      .where(and(
        eq(leadContacts.accountId, accountId),
        eq(leadContacts.leadId, lead.id),
        eq(leadContacts.kind, 'email'),
      ))
      .orderBy(desc(leadContacts.isPrimary), asc(leadContacts.createdAt), asc(leadContacts.id))
      .limit(1);
    address = contact?.value ?? null;
  }
  if (!address) throw new CommandError('invalid_input', 'no_email');

  const now = new Date();
  if (automated && lead.replyUntil !== null && lead.replyUntil.getTime() <= now.getTime()) {
    return {
      output: { conversation_id: session.id, withheld: true },
      events: [closedWindowEvent({
        accountId,
        leadId: lead.id,
        replyUntil: lead.replyUntil,
        body: parsed.body,
        attachments: [],
        channel: 'email',
        service,
        category,
        activityId: null,
      })],
    };
  }

  return queueOutbound(tx, {
    accountId,
    leadId: lead.id,
    conversationId: session.id,
    channel: 'email',
    service,
    body: parsed.body,
    meta: { subject: parsed.subject },
    actor: ctx.actor,
    address,
    transportRef: route?.transport_ref ?? null,
    category,
    activityId: null,
  });
};
