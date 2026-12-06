import { messageSend } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import {
  findOrCreateConversation,
  latestOptOutRequestedAt,
  normalizeAddress,
  primaryLeadAddress,
} from '../conversations/conversation.ts';
import { canSend } from '../conversations/policy.ts';
import { isSimulatedAddress } from '../conversations/simulated.ts';
import { accounts, connections, leads, messages } from '../db/schema.ts';
import { moveLeadStage, type Stage } from '../leads/stage.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import type { Handler } from '../pipeline.ts';

export const messageSendHandler: Handler = async (tx, input, ctx) => {
  const parsed = messageSend.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  // Serialize with lead.handoff: a handoff that commits first is visible to canSend.
  const [lead] = await tx
    .select({ id: leads.id, stage: leads.stage, assistantState: leads.assistantState })
    .from(leads)
    .where(and(eq(leads.id, parsed.lead_id), eq(leads.accountId, ctx.accountId)))
    .limit(1)
    .for('update');
  const [account] = await tx
    .select({ country: accounts.country })
    .from(accounts)
    .where(eq(accounts.id, ctx.accountId))
    .limit(1);
  const [connection] = await tx
    .select({ id: connections.id, source: connections.source, status: connections.status })
    .from(connections)
    .where(and(eq(connections.id, parsed.connection_id), eq(connections.accountId, ctx.accountId)))
    .limit(1);
  if (!lead || !account || !connection) throw new CommandError('forbidden');

  // `simulated` is a connection source, not a fourth channel: a human operator
  // plays the lead on a reserved test contact across the existing channels.
  const sources = parsed.channel === 'email' ? ['gmail', 'outlook'] : ['twilio'];
  if (connection.source !== 'simulated' && !sources.includes(connection.source)) {
    throw new CommandError('invalid_input', 'connection does not support channel');
  }
  if (connection.status !== 'active') throw new CommandError('invalid_input', 'connection disabled');

  const address = parsed.to
    ? normalizeAddress(parsed.to, parsed.channel, account.country)
    : await primaryLeadAddress(tx, {
      accountId: ctx.accountId,
      leadId: lead.id,
      channel: parsed.channel,
      country: account.country,
    });
  if (connection.source === 'simulated' && !isSimulatedAddress(address, parsed.channel, account.country)) {
    throw new CommandError(
      'invalid_input',
      'Solo se puede enviar al contacto de prueba reservado',
    );
  }
  const conversation = await findOrCreateConversation(tx, {
    accountId: ctx.accountId,
    leadId: lead.id,
    channel: parsed.channel,
    connectionId: connection.id,
    leadAddress: address,
  });

  const decision = canSend({
    channel: parsed.channel,
    actor: ctx.actor,
    assistantState: lead.assistantState as 'active' | 'paused' | 'handoff' | 'opted_out',
    leadStage: lead.stage as Stage,
    optOutRequestedAt: await latestOptOutRequestedAt(tx, {
      accountId: ctx.accountId,
      leadId: lead.id,
    }),
    lastInboundAt: conversation.lastInboundAt,
    templateKey: parsed.template_key ?? null,
    windowExempt: connection.source === 'simulated',
    now: new Date(),
  });
  if (!decision.ok) throw new CommandError('send_blocked', decision.reason);

  const messageId = newId();
  await tx.insert(messages).values({
    id: messageId,
    accountId: ctx.accountId,
    conversationId: conversation.id,
    direction: 'outbound',
    body: parsed.body ?? '',
    templateKey: parsed.template_key ?? null,
    meta: {
      ...parsed.meta,
      ...(parsed.template_vars ? { template_vars: parsed.template_vars } : {}),
    },
    status: 'queued',
    sentBy: ctx.actor,
  });
  // The lead row is locked above, so the guarded move and the updated_at touch
  // take one statement: active conversations rise to the top of lead.list.
  const stageEvents = await moveLeadStage(tx, {
    accountId: ctx.accountId,
    leadId: lead.id,
    from: lead.stage as Stage,
    to: lead.stage === 'new' ? 'contacted' : lead.stage as Stage,
  });

  return {
    output: { message_id: messageId },
    events: [
      {
        type: 'temari.message.outbound_requested.v1',
        accountId: ctx.accountId,
        subject: `message/${messageId}`,
        data: {
          message_id: messageId,
          conversation_id: conversation.id,
          channel: parsed.channel,
          connection_id: connection.id,
        },
        lane: `send:${connection.id}`,
      },
      ...stageEvents,
    ],
  };
};
