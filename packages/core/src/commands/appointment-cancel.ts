import { appointmentCancel } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { activities } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

export const appointmentCancelHandler: Handler = async (tx, input, ctx) => {
  const parsed = appointmentCancel.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  const accountId = ctx.accountId;

  const [appointment] = await tx
    .select({
      id: activities.id,
      leadId: activities.leadId,
      refSource: activities.refSource,
      refId: activities.refId,
    })
    .from(activities)
    .where(and(
      eq(activities.id, parsed.activity_id),
      eq(activities.accountId, accountId),
      eq(activities.kind, 'appointment'),
      eq(activities.status, 'scheduled'),
    ))
    .limit(1);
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
        lead_id: appointment.leadId,
        ref_source: appointment.refSource,
        ref_id: appointment.refId,
      },
    }],
  };
};
