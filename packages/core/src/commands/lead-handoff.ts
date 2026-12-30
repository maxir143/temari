import { leadHandoff, renderTemplate } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { loadOrCreateSession } from '../conversations/conversation.ts';
import { accounts, assistantConfigs, conversations, leads } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { takeOpenQuestions } from '../leads/open-questions.ts';
import type { EmittedEvent, Handler } from '../pipeline.ts';
import { checkReplyAnchor, messageReplyHandler } from './message-reply.ts';
import { transitionLeadToHandoff } from './lead-handoff-transition.ts';

const ACTOR_TYPES = ['api_key', 'operator', 'assistant'];

export const leadHandoffHandler: Handler = async (tx, input, ctx) => {
  const parsed = leadHandoff.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (!ACTOR_TYPES.includes(ctx.actor.type)) throw new CommandError('forbidden');

  const [lead] = await tx
    .select({
      id: leads.id,
      name: leads.name,
      agentName: leads.agentName,
      assistantState: leads.assistantState,
      stage: leads.stage,
      assistantRunId: leads.assistantRunId,
      refSource: leads.refSource,
      refId: leads.refId,
    })
    .from(leads)
    .where(and(eq(leads.id, parsed.lead_id), eq(leads.accountId, ctx.accountId)))
    .limit(1)
    .for('update');
  if (!lead) throw new CommandError('invalid_input', 'lead not found');
  // Check every anchor once, before the first write of the transaction: storing a
  // message changes the newest-message anchor the next message would compare against.
  let messagesAllowed = true;
  if (ctx.anchor !== undefined) {
    try {
      await checkReplyAnchor(tx, ctx.accountId, lead, ctx.anchor);
    } catch (error) {
      if (
        error instanceof CommandError
        && error.code === 'conflict'
        && (error.message === 'opt_out_pending' || error.message === 'reply_answered')
      ) {
        // A refused message never blocks or rolls back the handoff.
        messagesAllowed = false;
      } else {
        throw error;
      }
    }
  }
  if (lead.assistantState === 'opted_out') {
    throw new CommandError('invalid_input', 'lead opted out');
  }
  const note = parsed.note ?? null;
  const now = new Date();

  // A repeated handoff changes nothing and emits nothing, except an assistant
  // listening alert: its note is stored and one repeat event reaches the host.
  if (lead.assistantState === 'handoff') {
    if (ctx.actor.type !== 'assistant' || note === null) {
      return { output: { lead_id: lead.id }, events: [] };
    }
    const repeated = await loadOrCreateSession(tx, {
      accountId: ctx.accountId,
      leadId: lead.id,
      channel: 'chat',
    });
    await tx.update(conversations)
      .set({ handoffNote: note, handoffNoteAt: now, updatedAt: now })
      .where(eq(conversations.id, repeated.id));
    return {
      output: { lead_id: lead.id },
      events: [{
        type: 'temari.lead.handed_off.v1',
        accountId: ctx.accountId,
        subject: `lead/${lead.id}`,
        data: {
          lead_id: lead.id,
          ref_source: lead.refSource,
          ref_id: lead.refId,
          reason: parsed.reason,
          note,
          repeat: true,
          tags: repeated.tags,
          open_questions: await takeOpenQuestions(tx, ctx.accountId, lead.id),
        },
      }],
    };
  }

  const { anchor: _anchor, ...replyCtxBase } = ctx;
  const session = await loadOrCreateSession(tx, {
    accountId: ctx.accountId,
    leadId: lead.id,
    channel: 'chat',
  });
  const events: EmittedEvent[] = [];
  // Pinned knobs decide the optional fixed handoff text and listening after
  // handoff; no conversation or null pin runs the built-in defaults.
  const [pinned] = session.assistantConfigId === null
    ? []
    : await tx
        .select({
          mode: assistantConfigs.handoffMessageMode,
          message: assistantConfigs.handoffMessage,
          agentName: assistantConfigs.agentName,
        })
        .from(assistantConfigs)
        .where(and(
          eq(assistantConfigs.id, session.assistantConfigId),
          eq(assistantConfigs.accountId, ctx.accountId),
        ))
        .limit(1);
  const mode = pinned?.mode ?? 'off';
  const handoffMessage = pinned?.message ?? null;

  const handoffMessageSends = ctx.actor.type === 'assistant'
    && handoffMessage !== null
    && (mode === 'always' || (mode === 'budget' && parsed.reason === 'turn budget'));

  async function sendReplyMessage(
    input: Record<string, unknown>,
    replyCtx: typeof ctx,
  ): Promise<void> {
    if (!messagesAllowed) return;
    try {
      const sent = await messageReplyHandler(tx, input, replyCtx);
      events.push(...sent.events);
    } catch (error) {
      if (error instanceof CommandError) {
        // Lease loss, a lead no longer active or a newer inbound abort the whole handoff.
        if (
          error.code === 'conflict'
          && (error.message === 'lease_lost'
            || error.message === 'lead_not_active'
            || error.message === 'reply_anchor_changed'
            || error.message === 'message_anchor_changed')
        ) {
          throw error;
        }
        // Other refusals (closed window, opt-out, already answered, body cap) never
        // block or roll back the handoff.
        return;
      }
      throw error;
    }
  }

  if (handoffMessageSends) {
    // Same internal path as model replies so window, opt-out and delivery events
    // behave alike; a refusal never blocks the handoff. A withheld text still emits
    // its event so the host can deliver the text itself.
    const [account] = await tx
      .select({ name: accounts.name })
      .from(accounts)
      .where(eq(accounts.id, ctx.accountId!))
      .limit(1);
    const agentName = lead.agentName ?? pinned?.agentName ?? null;
    const body = renderTemplate(handoffMessage, {
      ...(agentName === null ? {} : { 'agent.name': agentName }),
      'account.name': account?.name ?? '',
      ...(lead.name === null ? {} : { 'lead.name': lead.name }),
    });
    await sendReplyMessage({ lead_id: lead.id, body }, {
      ...replyCtxBase,
      automation: { category: 'handoff' },
    });
  }

  if (ctx.actor.type === 'assistant') {
    // The current pin decides whether the account's handoff message goes out;
    // the fixed line is sent only when it does not.
    const line = handoffMessageSends ? undefined : ctx.handoffLine;
    if (ctx.handoffReply !== undefined) {
      const reply = ctx.handoffReply;
      const body = line === undefined
        ? reply.body
        : reply.body === undefined || reply.body === ''
          ? line.body
          : `${reply.body}\n\n${line.body}`;
      const replyToMessageId = reply.replyToMessageId ?? line?.replyToMessageId;
      await sendReplyMessage({
        lead_id: lead.id,
        ...(body === undefined ? {} : { body }),
        ...(reply.attachments === undefined ? {} : { attachments: reply.attachments }),
        ...(replyToMessageId === undefined
          ? {}
          : { reply_to_message_id: replyToMessageId }),
      }, {
        ...replyCtxBase,
        automation: {
          category: reply.category,
          ...(reply.activityId === undefined ? {} : { activityId: reply.activityId }),
        },
      });
    } else if (line !== undefined) {
      await sendReplyMessage({
        lead_id: lead.id,
        body: line.body,
        ...(line.replyToMessageId === undefined
          ? {}
          : { reply_to_message_id: line.replyToMessageId }),
      }, {
        ...replyCtxBase,
        automation: { category: 'handoff' },
      });
    }
  }

  events.push(await transitionLeadToHandoff(tx, {
    accountId: ctx.accountId,
    leadId: lead.id,
    session,
    reason: parsed.reason,
    note,
  }));

  return {
    output: { lead_id: lead.id },
    events,
  };
};
