import { calendarDelete } from '@temari/contracts';
import { and, eq, gt, sql } from 'drizzle-orm';
import { namedCalendar } from '../calendar.ts';
import { accounts, activities, agentAvailability, assistantConfigs, calendars } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

export const calendarDeleteHandler: Handler = async (tx, input, ctx) => {
  const parsed = calendarDelete.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  const accountId = ctx.accountId;

  await tx.select({ id: accounts.id })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .for('no key update');

  const calendar = await namedCalendar(tx, accountId, parsed.name);
  const [config] = await tx.select({ id: assistantConfigs.id })
    .from(assistantConfigs)
    .where(and(
      eq(assistantConfigs.accountId, accountId),
      eq(assistantConfigs.calendar, parsed.name),
    ))
    .limit(1);
  if (config) throw new CommandError('conflict', 'calendar is used by an assistant config');

  const [upcoming] = await tx.select({ id: activities.id })
    .from(activities)
    .where(and(
      eq(activities.accountId, accountId),
      eq(activities.calendarId, calendar.id),
      eq(activities.kind, 'appointment'),
      eq(activities.status, 'scheduled'),
      gt(activities.startsAt, new Date()),
    ))
    .limit(1);
  if (upcoming) throw new CommandError('conflict', 'calendar has a scheduled appointment');

  // shortcut: past appointments read as the default calendar after delete (FK needs null); keep a calendar name on the row if history must show it.
  await tx.update(activities)
    .set({ calendarId: null })
    .where(and(eq(activities.accountId, accountId), eq(activities.calendarId, calendar.id!)));
  await tx.delete(agentAvailability)
    .where(and(eq(agentAvailability.accountId, accountId), eq(agentAvailability.calendarId, calendar.id)));
  await tx.delete(calendars)
    .where(and(eq(calendars.accountId, accountId), eq(calendars.id, calendar.id)));

  return { output: { name: parsed.name }, events: [] };
};
