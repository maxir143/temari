import { messageSendEmail } from '@temari/contracts';
import { and, asc, desc, eq } from 'drizzle-orm';
import { loadOrCreateSession } from '../conversations/conversation.ts';
import { readChannelRoute } from '../conversations/route.ts';
import { closedWindowEvent, lockSendGate, queueOutbound } from '../conversations/send.ts';
import { leadContacts } from '../db/schema.ts';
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
    channel: 'internal',
  });
  const route = readChannelRoute(session.meta, 'email');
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
    body: parsed.body,
    meta: { subject: parsed.subject },
    actor: ctx.actor,
    address,
    transportRef: route?.transport_ref ?? null,
    category,
    activityId: null,
  });
};
