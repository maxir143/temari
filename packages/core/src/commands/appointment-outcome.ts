import { appointmentOutcome } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { activities, leads } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { EmittedEvent, Handler } from '../pipeline.ts';

const ACTOR_TYPES = ['user', 'api_key'];

export const appointmentOutcomeHandler: Handler = async (tx, input, ctx) => {
  const parsed = appointmentOutcome.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (!ACTOR_TYPES.includes(ctx.actor.type)) throw new CommandError('forbidden');
  const accountId = ctx.accountId;
  const now = new Date();

  const [appointment] = await tx
    .select({
      id: activities.id,
      leadId: activities.leadId,
      userId: activities.userId,
      kind: activities.kind,
      status: activities.status,
      startsAt: activities.startsAt,
      refSource: activities.refSource,
      refId: activities.refId,
    })
    .from(activities)
    .where(and(eq(activities.id, parsed.activity_id), eq(activities.accountId, accountId)))
    .limit(1)
    .for('update');
  if (
    !appointment
    || appointment.kind !== 'appointment'
    || appointment.status !== 'scheduled'
  ) {
    throw new CommandError('invalid_input', 'appointment not found');
  }
  if (appointment.startsAt.getTime() > now.getTime()) {
    throw new CommandError('invalid_input', 'appointment not started');
  }

  await tx.update(activities)
    .set({ status: 'done', outcome: parsed.outcome, updatedAt: now })
    .where(eq(activities.id, appointment.id));

  const events: EmittedEvent[] = [{
    type: 'temari.appointment.completed.v1',
    accountId,
    subject: `activity/${appointment.id}`,
    data: {
      activity_id: appointment.id,
      lead_id: appointment.leadId,
      user_id: appointment.userId,
      outcome: parsed.outcome,
      ref_source: appointment.refSource,
      ref_id: appointment.refId,
    },
  }];

  // Same effect as lead.assistant_resume, only for handoff and only on no_show.
  if (parsed.outcome === 'no_show') {
    const [lead] = await tx
      .select({
        id: leads.id,
        assistantState: leads.assistantState,
        refSource: leads.refSource,
        refId: leads.refId,
      })
      .from(leads)
      .where(and(eq(leads.id, appointment.leadId), eq(leads.accountId, accountId)))
      .limit(1)
      .for('update');
    if (lead?.assistantState === 'handoff') {
      await tx.update(leads)
        .set({ assistantState: 'active', updatedAt: now })
        .where(eq(leads.id, lead.id));
      events.push({
        type: 'temari.lead.assistant_resumed.v1',
        accountId,
        subject: `lead/${lead.id}`,
        data: {
          lead_id: lead.id,
          ref_source: lead.refSource,
          ref_id: lead.refId,
        },
      });
    }
  }

  return {
    output: { activity_id: appointment.id, outcome: parsed.outcome },
    events,
  };
};
