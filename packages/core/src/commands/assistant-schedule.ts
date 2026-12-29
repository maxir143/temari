import { assistantSchedule } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { leads } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

const ACTOR_TYPES = ['system'];

export const assistantScheduleHandler: Handler = async (tx, input, ctx) => {
  const parsed = assistantSchedule.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (!ACTOR_TYPES.includes(ctx.actor.type)) throw new CommandError('forbidden');

  const [lead] = await tx
    .select({ id: leads.id })
    .from(leads)
    .where(and(eq(leads.id, parsed.lead_id), eq(leads.accountId, ctx.accountId)))
    .limit(1);
  if (!lead) throw new CommandError('not_found', 'lead not found');

  return {
    output: { scheduled_at: parsed.at },
    events: [{
      type: 'temari.assistant.due.v1',
      accountId: ctx.accountId,
      subject: `lead/${lead.id}`,
      data: {
        lead_id: lead.id,
        purpose: parsed.purpose,
        step: parsed.step,
        ...(parsed.activity_id === undefined ? {} : { activity_id: parsed.activity_id }),
        ...(parsed.silence_from === undefined ? {} : { silence_from: parsed.silence_from }),
        ...(parsed.after_message_id === undefined ? {} : { after_message_id: parsed.after_message_id }),
        ...(parsed.first_contact === undefined ? {} : { first_contact: parsed.first_contact }),
        ...(parsed.starts_at === undefined ? {} : { starts_at: parsed.starts_at }),
        ...(parsed.handed_off_at === undefined ? {} : { handed_off_at: parsed.handed_off_at }),
        ...(parsed.handoff_reason === undefined ? {} : { handoff_reason: parsed.handoff_reason }),
      },
      availableAt: new Date(parsed.at),
    }],
  };
};
