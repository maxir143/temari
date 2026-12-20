import { leadHandoff } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { assistantConfigs, conversations, leads } from '../db/schema.ts';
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
  // A repeated handoff changes nothing and emits nothing.
  if (lead.assistantState === 'handoff') {
    return { output: { lead_id: lead.id }, events: [] };
  }

  const events: EmittedEvent[] = [];
  // Pinned knobs decide the optional fixed handoff text; no conversation or null
  // pin runs the built-in defaults (`off`).
  const [pinned] = await tx
    .select({
      configId: conversations.assistantConfigId,
      mode: assistantConfigs.handoffMessageMode,
      message: assistantConfigs.handoffMessage,
    })
    .from(conversations)
    .leftJoin(assistantConfigs, eq(conversations.assistantConfigId, assistantConfigs.id))
    .where(and(
      eq(conversations.accountId, ctx.accountId),
      eq(conversations.leadId, lead.id),
    ))
    .limit(1);
  const mode = pinned?.configId ? pinned.mode : 'off';
  const handoffMessage = pinned?.configId ? pinned.message : null;
  if (
    ctx.actor.type === 'assistant'
    && handoffMessage !== null
    && (mode === 'always' || (mode === 'budget' && parsed.reason === 'turn budget'))
  ) {
    // Same internal path as model replies so window, opt-out and delivery events
    // behave alike; a refusal never blocks the handoff. A withheld text still emits
    // its event so the host can deliver the text itself.
    try {
      const sent = await messageReplyHandler(tx, { lead_id: lead.id, body: handoffMessage }, ctx);
      events.push(...sent.events);
    } catch (error) {
      if (!(error instanceof CommandError)) throw error;
    }
  }

  await tx.update(leads)
    .set({ assistantState: 'handoff', updatedAt: new Date() })
    .where(eq(leads.id, lead.id));

  events.push({
    type: 'temari.lead.handed_off.v1',
    accountId: ctx.accountId,
    subject: `lead/${lead.id}`,
    data: {
      lead_id: lead.id,
      ref_source: lead.refSource,
      ref_id: lead.refId,
      reason: parsed.reason,
    },
  });

  return {
    output: { lead_id: lead.id },
    events,
  };
};
