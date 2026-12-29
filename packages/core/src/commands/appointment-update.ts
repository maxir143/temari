import { appointmentUpdate } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { isDeepStrictEqual } from 'node:util';
import { accounts, activities, leads } from '../db/schema.ts';
import { calendarOf } from '../calendar.ts';
import { CommandError } from '../errors.ts';
import { mergeMetadata } from '../metadata.ts';
import type { Handler } from '../pipeline.ts';
import {
  accountPropertyIdById,
  assertAssistantStateAllows,
  assertBookingSchedule,
  assertLeadStageOpen,
  type AppointmentLead,
} from './appointment-shared.ts';

const ACTOR_TYPES = ['api_key', 'operator', 'assistant'] as const;

export const appointmentUpdateHandler: Handler = async (tx, input, ctx) => {
  const parsed = appointmentUpdate.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (!(ACTOR_TYPES as readonly string[]).includes(ctx.actor.type)) {
    throw new CommandError('forbidden');
  }
  if (parsed.force === true && ctx.actor.type === 'assistant') {
    throw new CommandError('forbidden');
  }
  const accountId = ctx.accountId;
  const now = new Date();

  // Same lock order as appointment.book: account row, then lead, then activity.
  const [account] = await tx
    .select({ visitCapacity: accounts.visitCapacity })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .limit(1)
    .for('no key update');
  if (!account) throw new CommandError('not_found', 'account not found');

  const identityWhere = parsed.activity_id !== undefined
    ? [eq(activities.id, parsed.activity_id)]
    : [
        eq(activities.refSource, parsed.ref_source!),
        eq(activities.refId, parsed.ref_id!),
      ];
  const [found] = await tx
    .select({
      id: activities.id,
      leadId: activities.leadId,
      kind: activities.kind,
      status: activities.status,
    })
    .from(activities)
    .where(and(
      ...identityWhere,
      eq(activities.accountId, accountId),
      eq(activities.kind, 'appointment'),
    ))
    .limit(1);
  if (!found || found.status !== 'scheduled') {
    throw new CommandError('invalid_input', 'appointment not found');
  }

  let lead: AppointmentLead | null = null;
  if (found.leadId !== null) {
    const [row] = await tx
      .select({
        id: leads.id,
        stage: leads.stage,
        assistantState: leads.assistantState,
        anchorPropertyId: leads.anchorPropertyId,
      })
      .from(leads)
      .where(and(eq(leads.id, found.leadId), eq(leads.accountId, accountId)))
      .limit(1)
      .for('update');
    if (!row) throw new CommandError('invalid_input', 'lead not found');
    lead = row;
  }

  const [appointment] = await tx
    .select({
      id: activities.id,
      leadId: activities.leadId,
      propertyId: activities.propertyId,
      status: activities.status,
      startsAt: activities.startsAt,
      endsAt: activities.endsAt,
      note: activities.note,
      metadata: activities.metadata,
      refSource: activities.refSource,
      refId: activities.refId,
      calendarId: activities.calendarId,
      mode: activities.mode,
      meetingUrl: activities.meetingUrl,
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
  // The visit stays on its calendar: a move is checked against that calendar only.
  const calendar = await calendarOf(tx, accountId, appointment.calendarId);

  if (ctx.actor.type === 'assistant') {
    if (lead === null) throw new CommandError('forbidden');
    assertLeadStageOpen(lead);
    assertAssistantStateAllows(lead, true);
  }

  const oldStartsAt = appointment.startsAt;
  const oldEndsAt = appointment.endsAt;
  const newStartsAt = parsed.starts_at !== undefined
    ? new Date(parsed.starts_at)
    : oldStartsAt;
  const durationMs = parsed.duration_minutes !== undefined
    ? parsed.duration_minutes * 60_000
    : oldEndsAt !== null
      ? oldEndsAt.getTime() - oldStartsAt.getTime()
      : 60 * 60_000;
  const newEndsAt = new Date(newStartsAt.getTime() + durationMs);
  if (newEndsAt.getTime() <= newStartsAt.getTime()) {
    throw new CommandError('invalid_input', 'end must be after start');
  }
  const newPropertyId = parsed.property_id === undefined
    ? appointment.propertyId
    : parsed.property_id === null
      ? null
      : parsed.property_id === appointment.propertyId
        ? appointment.propertyId
        : await accountPropertyIdById(tx, accountId, parsed.property_id, ctx.inventoryScope);
  const newNote = parsed.note === undefined ? appointment.note : parsed.note;
  const newMode = parsed.mode ?? appointment.mode;
  if (newMode === 'in_person' && parsed.meeting_url) {
    throw new CommandError('invalid_input', 'meeting_url needs online mode');
  }
  // Changing to in_person clears the link; otherwise an omitted link is kept.
  const newMeetingUrl = newMode === 'in_person'
    ? null
    : parsed.meeting_url === undefined ? appointment.meetingUrl : parsed.meeting_url;
  const newMetadata = parsed.metadata === undefined
    ? appointment.metadata
    : mergeMetadata(appointment.metadata, parsed.metadata);

  const timeChanged = newStartsAt.getTime() !== oldStartsAt.getTime();
  const lengthChanged = parsed.duration_minutes !== undefined
    && (oldEndsAt === null
      || durationMs !== oldEndsAt.getTime() - oldStartsAt.getTime());
  const scheduleChanged = timeChanged || lengthChanged;
  const changed = scheduleChanged
    || newPropertyId !== appointment.propertyId
    || newNote !== appointment.note
    || newMode !== appointment.mode
    || newMeetingUrl !== appointment.meetingUrl
    || !isDeepStrictEqual(newMetadata, appointment.metadata);

  if (scheduleChanged && lead !== null) assertLeadStageOpen(lead);
  if (scheduleChanged && parsed.force !== true) {
    await assertBookingSchedule(tx, {
      accountId,
      calendarId: calendar.id,
      visitCapacity: calendar.visitCapacity,
      startsAt: newStartsAt,
      endsAt: newEndsAt,
      leadId: appointment.leadId,
      now,
      excludeActivityId: appointment.id,
    });
  }

  if (!changed) {
    return {
      output: {
        activity_id: appointment.id,
        starts_at: oldStartsAt.toISOString(),
        ends_at: newEndsAt.toISOString(),
      },
      events: [],
    };
  }

  await tx.update(activities)
    .set({
      startsAt: newStartsAt,
      endsAt: newEndsAt,
      propertyId: newPropertyId,
      note: newNote,
      mode: newMode,
      meetingUrl: newMeetingUrl,
      metadata: newMetadata,
      updatedAt: now,
    })
    .where(and(eq(activities.id, appointment.id), eq(activities.accountId, accountId)));

  return {
    output: {
      activity_id: appointment.id,
      starts_at: newStartsAt.toISOString(),
      ends_at: newEndsAt.toISOString(),
    },
    events: [{
      type: 'temari.appointment.updated.v1',
      accountId,
      subject: `activity/${appointment.id}`,
      data: {
        activity_id: appointment.id,
        lead_id: appointment.leadId ?? null,
        property_id: newPropertyId,
        starts_at: newStartsAt.toISOString(),
        ends_at: newEndsAt.toISOString(),
        previous_starts_at: oldStartsAt.toISOString(),
        ref_source: appointment.refSource,
        ref_id: appointment.refId,
        mode: newMode,
        meeting_url: newMeetingUrl,
        calendar: calendar.name,
      },
    }],
  };
};
