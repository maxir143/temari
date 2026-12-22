import { appointmentCancel } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { activities, leads } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';
import { assertAssistantStateAllows, assertLeadStageOpen } from './appointment-shared.ts';

export const appointmentCancelHandler: Handler = async (tx, input, ctx) => {
  const parsed = appointmentCancel.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  const accountId = ctx.accountId;

  const identityWhere = parsed.activity_id !== undefined
    ? [eq(activities.id, parsed.activity_id)]
    : [
        eq(activities.refSource, parsed.ref_source!),
        eq(activities.refId, parsed.ref_id!),
      ];
  const [found] = await tx
    .select({ id: activities.id, leadId: activities.leadId })
    .from(activities)
    .where(and(
      ...identityWhere,
      eq(activities.accountId, accountId),
      eq(activities.kind, 'appointment'),
    ))
    .limit(1);
  if (!found) throw new CommandError('invalid_input', 'appointment not found');

  if (ctx.actor.type === 'assistant') {
    if (found.leadId === null) throw new CommandError('forbidden');
    const [lead] = await tx
      .select({ stage: leads.stage, assistantState: leads.assistantState })
      .from(leads)
      .where(and(eq(leads.id, found.leadId), eq(leads.accountId, accountId)))
      .limit(1)
      .for('update');
    if (!lead) throw new CommandError('forbidden');
    assertLeadStageOpen(lead);
    assertAssistantStateAllows(lead, true);
  }

  const [appointment] = await tx
    .select({
      id: activities.id,
      leadId: activities.leadId,
      propertyId: activities.propertyId,
      refSource: activities.refSource,
      refId: activities.refId,
    })
    .from(activities)
    .where(and(
      eq(activities.id, found.id),
      eq(activities.accountId, accountId),
      eq(activities.kind, 'appointment'),
      eq(activities.status, 'scheduled'),
    ))
    .limit(1)
    .for('update');
  if (!appointment) throw new CommandError('invalid_input', 'appointment not found');

  await tx.update(activities)
    .set({ status: 'cancelled', updatedAt: new Date() })
    .where(eq(activities.id, appointment.id));

  return {
    output: { activity_id: appointment.id },
    events: [{
      type: 'temari.appointment.cancelled.v1',
      accountId,
      subject: `activity/${appointment.id}`,
      data: {
        activity_id: appointment.id,
        lead_id: appointment.leadId ?? null,
        property_id: appointment.propertyId ?? null,
        ref_source: appointment.refSource,
        ref_id: appointment.refId,
      },
    }],
  };
};
