import { appointmentOutcome } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { activities, leads } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { EmittedEvent, Handler } from '../pipeline.ts';

const ACTOR_TYPES = ['api_key', 'operator'];

export const appointmentOutcomeHandler: Handler = async (tx, input, ctx) => {
  const parsed = appointmentOutcome.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (!ACTOR_TYPES.includes(ctx.actor.type)) throw new CommandError('forbidden');
  const accountId = ctx.accountId;
  const now = new Date();

  const [found] = await tx
    .select({
      id: activities.id,
      leadId: activities.leadId,
      kind: activities.kind,
      status: activities.status,
    })
    .from(activities)
    .where(and(eq(activities.id, parsed.activity_id), eq(activities.accountId, accountId)))
    .limit(1);
  if (
    !found
    || found.kind !== 'appointment'
    || found.status !== 'scheduled'
  ) {
    throw new CommandError('invalid_input', 'appointment not found');
  }
  if (found.leadId === null) {
    throw new CommandError('invalid_input', 'appointment has no lead');
  }
  const leadId = found.leadId;

  // One lock order across appointment paths: account, lead, activity.
  const [lead] = await tx
    .select({
      id: leads.id,
      assistantState: leads.assistantState,
      refSource: leads.refSource,
      refId: leads.refId,
    })
    .from(leads)
    .where(and(eq(leads.id, leadId), eq(leads.accountId, accountId)))
    .limit(1)
    .for('update');
  if (!lead) throw new CommandError('invalid_input', 'appointment not found');

  const [appointment] = await tx
    .select({
      id: activities.id,
      leadId: activities.leadId,
      propertyId: activities.propertyId,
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
    || appointment.leadId !== leadId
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
      lead_id: leadId,
      property_id: appointment.propertyId ?? null,
      outcome: parsed.outcome,
      ref_source: appointment.refSource,
      ref_id: appointment.refId,
    },
  }];

  // A no_show reopens a handoff lead for the rebook run; the event still mirrors
  // the state change, and the worker's resume trigger ignores its cause.
  if (parsed.outcome === 'no_show' && lead.assistantState === 'handoff') {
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
        cause: 'no_show',
      },
    });
  }

  return {
    output: { activity_id: appointment.id, outcome: parsed.outcome },
    events,
  };
};
