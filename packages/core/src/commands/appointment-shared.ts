import { and, eq, gt, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { inCalendar } from '../calendar.ts';
import { localTime } from '../assistant/slots.ts';
import { activities, agentAvailability, properties } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { inventoryScopeIsEmpty, inventoryScopeSql, type InventoryScope } from '../inventory/scope.ts';
import type { Tx } from '../pipeline.ts';

export type AppointmentLead = {
  id: string;
  stage: string;
  assistantState: string;
  anchorPropertyId: string | null;
};

export function assertLeadStageOpen(lead: { stage: string }): void {
  if (lead.stage === 'trash') {
    throw new CommandError('invalid_input', 'lead is trashed');
  }
  if (lead.stage === 'discarded') {
    throw new CommandError('invalid_input', 'lead is discarded');
  }
}

export function assertAssistantStateAllows(
  lead: { assistantState: string },
  allowHandoff: boolean,
): void {
  const allowed = allowHandoff ? ['active', 'handoff'] : ['active'];
  if (!allowed.includes(lead.assistantState)) {
    throw new CommandError('forbidden', 'assistant_paused');
  }
}

/** The lead's anchor home, or null when the command's scope does not include it. */
export async function visibleAnchorId(
  tx: Tx,
  accountId: string,
  anchorId: string | null,
  scope?: InventoryScope,
): Promise<string | null> {
  if (anchorId === null || inventoryScopeIsEmpty(scope)) return anchorId;
  const [property] = await tx
    .select({ id: properties.id })
    .from(properties)
    .where(and(eq(properties.id, anchorId), eq(properties.accountId, accountId), inventoryScopeSql(scope)))
    .limit(1);
  return property?.id ?? null;
}

/** A home outside the chat's scope is "not found", the same as an unknown id. */
export async function accountPropertyIdById(
  tx: Tx,
  accountId: string,
  propertyId: string,
  scope?: InventoryScope,
): Promise<string> {
  const [property] = await tx
    .select({ id: properties.id })
    .from(properties)
    .where(and(eq(properties.id, propertyId), eq(properties.accountId, accountId), inventoryScopeSql(scope)))
    .limit(1);
  if (!property) throw new CommandError('invalid_input', 'property not found');
  return property.id;
}

export async function accountPropertyIdByRef(
  tx: Tx,
  accountId: string,
  refSource: string,
  refId: string,
  scope?: InventoryScope,
): Promise<string> {
  const [property] = await tx
    .select({ id: properties.id })
    .from(properties)
    .where(and(
      eq(properties.accountId, accountId),
      eq(properties.refSource, refSource),
      eq(properties.refId, refId),
      inventoryScopeSql(scope),
    ))
    .limit(1);
  if (!property) throw new CommandError('invalid_input', 'property not found');
  return property.id;
}

/** Notice, one-visit-per-lead, availability and capacity checks shared by book and update. */
export async function assertBookingSchedule(
  tx: Tx,
  input: {
    accountId: string;
    calendarId: string | null;
    visitCapacity: number;
    startsAt: Date;
    endsAt: Date;
    leadId: string | null;
    now: Date;
    excludeActivityId?: string;
  },
): Promise<void> {
  const { accountId, calendarId, visitCapacity, startsAt, endsAt, leadId, now, excludeActivityId } = input;
  if (startsAt.getTime() < now.getTime() + 60 * 60_000) {
    throw new CommandError('invalid_input', 'too soon');
  }

  if (leadId) {
    const conditions = [
      eq(activities.accountId, accountId),
      eq(activities.leadId, leadId),
      eq(activities.kind, 'appointment'),
      eq(activities.status, 'scheduled'),
      gt(activities.startsAt, now),
    ];
    if (excludeActivityId !== undefined) {
      conditions.push(ne(activities.id, excludeActivityId));
    }
    const [booked] = await tx
      .select({ id: activities.id })
      .from(activities)
      .where(and(...conditions))
      .limit(1);
    if (booked) throw new CommandError('invalid_input', 'lead already has an appointment');
  }

  const slots = await tx
    .select()
    .from(agentAvailability)
    .where(and(eq(agentAvailability.accountId, accountId), inCalendar(agentAvailability.calendarId, calendarId)));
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

  const overlapConditions = [
    eq(activities.accountId, accountId),
    inCalendar(activities.calendarId, calendarId),
    eq(activities.kind, 'appointment'),
    eq(activities.status, 'scheduled'),
    lt(activities.startsAt, endsAt),
    or(isNull(activities.endsAt), gt(activities.endsAt, startsAt)),
  ];
  if (excludeActivityId !== undefined) {
    overlapConditions.push(ne(activities.id, excludeActivityId));
  }
  const [overlapping] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(activities)
    .where(and(...overlapConditions));
  if ((overlapping?.count ?? 0) >= visitCapacity) {
    throw new CommandError('invalid_input', 'slot taken');
  }
}
