import { calendarSet } from '@temari/contracts';
import { and, eq, sql } from 'drizzle-orm';
import { assertTimezone, sortSlots } from './availability-set.ts';
import { accounts, agentAvailability, calendars } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import type { Handler } from '../pipeline.ts';

const MAX_CALENDARS = 20;

export const calendarSetHandler: Handler = async (tx, input, ctx) => {
  const parsed = calendarSet.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  const accountId = ctx.accountId;
  assertTimezone(parsed.timezone);
  const slots = sortSlots(parsed.slots);

  // Same account-row lock as assistant_config.create: the calendar count cannot race.
  await tx.select({ id: accounts.id })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .for('no key update');

  const [existing] = await tx.select({ id: calendars.id })
    .from(calendars)
    .where(and(eq(calendars.accountId, accountId), eq(calendars.name, parsed.name)))
    .limit(1);
  let calendarId = existing?.id;
  if (calendarId) {
    await tx.update(calendars)
      .set({
        timezone: parsed.timezone,
        visitCapacity: parsed.visit_capacity,
        updatedAt: new Date(),
      })
      .where(eq(calendars.id, calendarId));
  } else {
    const [count] = await tx.select({ count: sql<number>`count(*)::int` })
      .from(calendars)
      .where(eq(calendars.accountId, accountId));
    if ((count?.count ?? 0) >= MAX_CALENDARS) {
      throw new CommandError('invalid_input', 'too many calendars');
    }
    calendarId = newId();
    await tx.insert(calendars).values({
      id: calendarId,
      accountId,
      name: parsed.name,
      timezone: parsed.timezone,
      visitCapacity: parsed.visit_capacity,
    });
  }

  await tx.delete(agentAvailability)
    .where(and(eq(agentAvailability.accountId, accountId), eq(agentAvailability.calendarId, calendarId)));
  if (slots.length > 0) {
    await tx.insert(agentAvailability).values(slots.map((slot) => ({
      id: newId(),
      accountId,
      calendarId,
      weekday: slot.weekday,
      startMinute: slot.start_minute,
      endMinute: slot.end_minute,
      timezone: parsed.timezone,
    })));
  }

  return { output: { calendar_id: calendarId, slots: slots.length }, events: [] };
};
