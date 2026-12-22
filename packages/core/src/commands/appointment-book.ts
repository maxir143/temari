import { appointmentBook } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { accounts, activities, leads } from '../db/schema.ts';
import {
  accountPropertyIdById,
  accountPropertyIdByRef,
  assertAssistantStateAllows,
  assertBookingSchedule,
  assertLeadStageOpen,
} from './appointment-shared.ts';
import { moveLeadStage, type Stage } from '../leads/stage.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import { cleanMetadata } from '../metadata.ts';
import type { Handler } from '../pipeline.ts';

export const appointmentBookHandler: Handler = async (tx, input, ctx) => {
  const parsed = appointmentBook.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (
    parsed.force === true
    && ctx.actor.type !== 'api_key'
    && ctx.actor.type !== 'operator'
  ) throw new CommandError('forbidden');
  const accountId = ctx.accountId;

  const startsAt = new Date(parsed.starts_at);
  const endsAt = new Date(startsAt.getTime() + parsed.duration_minutes * 60_000);
  if (endsAt.getTime() <= startsAt.getTime()) {
    throw new CommandError('invalid_input', 'end must be after start');
  }
  const now = new Date();

  // Serializes bookings for this account: every booking waits on the same account row.
  const [account] = await tx
    .select({ visitCapacity: accounts.visitCapacity })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .limit(1)
    .for('no key update');
  if (!account) throw new CommandError('not_found', 'account not found');

  if (parsed.ref_source !== undefined && parsed.ref_id !== undefined) {
    const [existing] = await tx
      .select({ id: activities.id, startsAt: activities.startsAt, endsAt: activities.endsAt })
      .from(activities)
      .where(and(
        eq(activities.accountId, accountId),
        eq(activities.refSource, parsed.ref_source),
        eq(activities.refId, parsed.ref_id),
      ))
      .limit(1);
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

  let lead: {
    id: string;
    stage: string;
    assistantState: string;
    anchorPropertyId: string | null;
  } | null = null;
  if (parsed.lead_id !== undefined) {
    // Lock the lead so a handoff cannot slip between the actor check and the booking.
    const [row] = await tx
      .select({
        id: leads.id,
        stage: leads.stage,
        assistantState: leads.assistantState,
        anchorPropertyId: leads.anchorPropertyId,
      })
      .from(leads)
      .where(and(eq(leads.id, parsed.lead_id), eq(leads.accountId, accountId)))
      .limit(1)
      .for('update');
    if (!row) throw new CommandError('invalid_input', 'lead not found');
    assertLeadStageOpen(row);
    if (ctx.actor.type === 'assistant') assertAssistantStateAllows(row, false);
    lead = row;
  } else if (parsed.force !== true) {
    throw new CommandError('invalid_input', 'lead required');
  }

  let propertyId: string | null = null;
  if (parsed.property_ref_source !== undefined && parsed.property_ref_id !== undefined) {
    propertyId = await accountPropertyIdByRef(
      tx, accountId, parsed.property_ref_source, parsed.property_ref_id,
    );
  } else if (parsed.property_id !== undefined) {
    if (parsed.property_id !== null) {
      propertyId = await accountPropertyIdById(tx, accountId, parsed.property_id);
    }
  } else if (lead !== null && lead.anchorPropertyId !== null) {
    propertyId = lead.anchorPropertyId;
  }

  if (parsed.force !== true) {
    await assertBookingSchedule(tx, {
      accountId,
      visitCapacity: account.visitCapacity,
      startsAt,
      endsAt,
      leadId: lead?.id ?? null,
      now,
    });
  }

  const activityId = newId();
  await tx.insert(activities).values({
    id: activityId,
    accountId,
    leadId: lead?.id ?? null,
    propertyId,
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
  const stageEvents = lead ? await moveLeadStage(tx, {
    accountId,
    leadId: lead.id,
    from: lead.stage as Stage,
    to: 'appointment',
    now,
  }) : [];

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
          lead_id: lead?.id ?? null,
          property_id: propertyId,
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
