import { appointmentBook } from '@temari/contracts';
import { and, eq, gt, isNull, lt, or } from 'drizzle-orm';
import { localTime } from '../assistant/slots.ts';
import { activities, agentAvailability, leads, memberships } from '../db/schema.ts';
import { moveLeadStage, type Stage } from '../leads/stage.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import { cleanMetadata } from '../metadata.ts';
import type { Handler } from '../pipeline.ts';

export const appointmentBookHandler: Handler = async (tx, input, ctx) => {
  const parsed = appointmentBook.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  const accountId = ctx.accountId;

  const startsAt = new Date(parsed.starts_at);
  const endsAt = new Date(startsAt.getTime() + parsed.duration_minutes * 60_000);
  const now = new Date();

  // Serializes bookings for this agent: every booking waits on the same membership row.
  const locked = await tx
    .select({ userId: memberships.userId })
    .from(memberships)
    .where(and(
      eq(memberships.accountId, accountId),
      eq(memberships.userId, parsed.user_id),
    ))
    .for('update');
  if (locked.length === 0) throw new CommandError('invalid_input', 'user not a member');

  if (parsed.ref_source !== undefined && parsed.ref_id !== undefined) {
    const [existing] = await tx
      .select({ id: activities.id, startsAt: activities.startsAt, endsAt: activities.endsAt })
      .from(activities)
      .where(and(
        eq(activities.accountId, accountId),
        eq(activities.refSource, parsed.ref_source),
        eq(activities.refId, parsed.ref_id),
      ))
      .limit(1)
      .for('update');
    if (existing) {
      return {
        output: {
          activity_id: existing.id,
          starts_at: existing.startsAt.toISOString(),
          ends_at: (existing.endsAt ?? existing.startsAt).toISOString(),
        },
        events: [],
      };
    }
  }

  if (startsAt.getTime() < now.getTime() + 60 * 60_000) {
    throw new CommandError('invalid_input', 'too soon');
  }

  // Lock the lead so a handoff cannot slip between the actor check and the booking.
  const [lead] = await tx
    .select({ id: leads.id, stage: leads.stage, assistantState: leads.assistantState })
    .from(leads)
    .where(and(eq(leads.id, parsed.lead_id), eq(leads.accountId, accountId)))
    .limit(1)
    .for('update');
  if (!lead) throw new CommandError('invalid_input', 'lead not found');
  if (lead.stage === 'trash') throw new CommandError('invalid_input', 'lead is trashed');
  if (ctx.actor.type === 'assistant' && lead.assistantState !== 'active') {
    throw new CommandError('forbidden', 'assistant_paused');
  }

  const [booked] = await tx
    .select({ id: activities.id })
    .from(activities)
    .where(and(
      eq(activities.accountId, accountId),
      eq(activities.leadId, lead.id),
      eq(activities.kind, 'appointment'),
      eq(activities.status, 'scheduled'),
      gt(activities.startsAt, now),
    ))
    .limit(1);
  if (booked) throw new CommandError('invalid_input', 'lead already has an appointment');

  const slots = await tx
    .select()
    .from(agentAvailability)
    .where(and(
      eq(agentAvailability.accountId, accountId),
      eq(agentAvailability.userId, parsed.user_id),
    ));
  const insideSlot = slots.some((slot) => {
    const start = localTime(startsAt, slot.timezone);
    const end = localTime(endsAt, slot.timezone);
    // A slot ending at 1440 is a local midnight: the end belongs to the next day.
    const endsAtMidnight = slot.endMinute === 1440
      && end.weekday === (slot.weekday + 1) % 7
      && end.minute === 0;
    return start.weekday === slot.weekday
      && start.minute >= slot.startMinute
      && (end.weekday === slot.weekday
        ? end.minute <= slot.endMinute
        : endsAtMidnight);
  });
  if (!insideSlot) throw new CommandError('invalid_input', 'outside availability');

  const overlapping = await tx
    .select({ id: activities.id })
    .from(activities)
    .where(and(
      eq(activities.accountId, accountId),
      eq(activities.userId, parsed.user_id),
      eq(activities.kind, 'appointment'),
      eq(activities.status, 'scheduled'),
      lt(activities.startsAt, endsAt),
      or(isNull(activities.endsAt), gt(activities.endsAt, startsAt)),
    ))
    .limit(1);
  if (overlapping.length > 0) throw new CommandError('invalid_input', 'slot taken');

  const activityId = newId();
  await tx.insert(activities).values({
    id: activityId,
    accountId,
    leadId: lead.id,
    userId: parsed.user_id,
    kind: 'appointment',
    status: 'scheduled',
    startsAt,
    endsAt,
    note: parsed.note ?? null,
    metadata: cleanMetadata(parsed.metadata),
    refSource: parsed.ref_source ?? null,
    refId: parsed.ref_id ?? null,
    createdBy: ctx.actor,
    createdAt: now,
    updatedAt: now,
  });
  const stageEvents = await moveLeadStage(tx, {
    accountId,
    leadId: lead.id,
    from: lead.stage as Stage,
    to: 'appointment',
    now,
  });

  return {
    output: {
      activity_id: activityId,
      starts_at: startsAt.toISOString(),
      ends_at: endsAt.toISOString(),
    },
    events: [
      {
        type: 'temari.appointment.booked.v1',
        accountId,
        subject: `activity/${activityId}`,
        data: {
          activity_id: activityId,
          lead_id: lead.id,
          user_id: parsed.user_id,
          starts_at: startsAt.toISOString(),
          ends_at: endsAt.toISOString(),
          ref_source: parsed.ref_source ?? null,
          ref_id: parsed.ref_id ?? null,
        },
      },
      ...stageEvents,
    ],
  };
};
