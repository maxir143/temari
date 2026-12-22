import { leadHandoff, renderTemplate } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { loadOrCreateSession } from '../conversations/conversation.ts';
import { accounts, assistantConfigs, conversations, leads } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { EmittedEvent, Handler } from '../pipeline.ts';
import { messageReplyHandler } from './message-reply.ts';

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
      refSource: leads.refSource,
      refId: leads.refId,
    })
    .from(leads)
    .where(and(eq(leads.id, parsed.lead_id), eq(leads.accountId, ctx.accountId)))
    .limit(1)
    .for('update');
  if (!lead) throw new CommandError('invalid_input', 'lead not found');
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
      channel: 'internal',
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
        },
      }],
    };
  }

  const session = await loadOrCreateSession(tx, {
    accountId: ctx.accountId,
    leadId: lead.id,
    channel: 'internal',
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
          afterHandoff: assistantConfigs.afterHandoff,
        })
        .from(assistantConfigs)
        .where(and(
          eq(assistantConfigs.id, session.assistantConfigId),
          eq(assistantConfigs.accountId, ctx.accountId),
        ))
        .limit(1);
  const mode = pinned?.mode ?? 'off';
  const handoffMessage = pinned?.message ?? null;
  const afterHandoff = pinned?.afterHandoff ?? 'listen';

  if (
    ctx.actor.type === 'assistant'
    && handoffMessage !== null
    && (mode === 'always' || (mode === 'budget' && parsed.reason === 'turn budget'))
  ) {
    // Same internal path as model replies so window, opt-out and delivery events
    // behave alike; a refusal never blocks the handoff. A withheld text still emits
    // its event so the host can deliver the text itself.
    try {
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
      const sent = await messageReplyHandler(tx, { lead_id: lead.id, body }, {
        ...ctx,
        automation: { category: 'handoff' },
      });
      events.push(...sent.events);
    } catch (error) {
      if (!(error instanceof CommandError)) throw error;
    }
  }

  await tx.update(leads)
    .set({ assistantState: 'handoff', updatedAt: now })
    .where(eq(leads.id, lead.id));
  await tx.update(conversations)
    .set({
      listening: afterHandoff === 'listen',
      handoffNote: note,
      handoffNoteAt: note === null ? null : now,
      updatedAt: now,
    })
    .where(eq(conversations.id, session.id));

  events.push({
    type: 'temari.lead.handed_off.v1',
    accountId: ctx.accountId,
    subject: `lead/${lead.id}`,
    data: {
      lead_id: lead.id,
      ref_source: lead.refSource,
      ref_id: lead.refId,
      reason: parsed.reason,
      note,
      repeat: false,
      tags: session.tags,
    },
  });

  return {
    output: { lead_id: lead.id },
    events,
  };
};
