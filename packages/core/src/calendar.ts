import type { SQL } from 'drizzle-orm';
import { and, eq, isNull } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import type { Db } from './db/client.ts';
import { accounts, assistantConfigs, calendars, conversations } from './db/schema.ts';
import { withAccount, type Tx } from './db/scope.ts';
import { CommandError } from './errors.ts';

/** A calendar: a named one, or the account default (id and name null). */
export type Calendar = {
  id: string | null;
  name: string | null;
  timezone: string;
  visitCapacity: number;
};

/** The account default calendar: account timezone and visit capacity. */
export async function defaultCalendar(tx: Tx, accountId: string): Promise<Calendar> {
  const [account] = await tx
    .select({ timezone: accounts.timezone, visitCapacity: accounts.visitCapacity })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .limit(1);
  if (!account) throw new CommandError('not_found', 'account not found');
  return { id: null, name: null, timezone: account.timezone, visitCapacity: account.visitCapacity };
}

export type NamedCalendar = Calendar & { id: string; name: string };

export async function namedCalendar(tx: Tx, accountId: string, name: string): Promise<NamedCalendar> {
  const [row] = await tx
    .select({
      id: calendars.id,
      name: calendars.name,
      timezone: calendars.timezone,
      visitCapacity: calendars.visitCapacity,
    })
    .from(calendars)
    .where(and(eq(calendars.accountId, accountId), eq(calendars.name, name)))
    .limit(1);
  if (!row) throw new CommandError('invalid_input', 'calendar not found');
  return row;
}

/** By stored id: null is the default calendar. */
export async function calendarOf(tx: Tx, accountId: string, calendarId: string | null): Promise<Calendar> {
  if (calendarId === null) return defaultCalendar(tx, accountId);
  const [row] = await tx
    .select({
      id: calendars.id,
      name: calendars.name,
      timezone: calendars.timezone,
      visitCapacity: calendars.visitCapacity,
    })
    .from(calendars)
    .where(and(eq(calendars.accountId, accountId), eq(calendars.id, calendarId)))
    .limit(1);
  if (!row) throw new CommandError('invalid_input', 'calendar not found');
  return row;
}

/** The calendar of the lead's pinned agent; the default when the agent names none or no pin exists. */
export async function pinnedCalendar(tx: Tx, accountId: string, leadId: string): Promise<Calendar> {
  const [row] = await tx
    .select({ calendar: assistantConfigs.calendar })
    .from(conversations)
    .leftJoin(assistantConfigs, eq(conversations.assistantConfigId, assistantConfigs.id))
    .where(and(eq(conversations.accountId, accountId), eq(conversations.leadId, leadId)))
    .limit(1);
  if (!row?.calendar) return defaultCalendar(tx, accountId);
  return namedCalendar(tx, accountId, row.calendar);
}

/** The calendar of a lead, read from its pinned agent (for the worker's visit flow). */
export function loadLeadCalendar(db: Db, accountId: string, leadId: string): Promise<Calendar> {
  return withAccount(db, accountId, (tx) => pinnedCalendar(tx, accountId, leadId));
}

/** Rows of one calendar; null is the default calendar. */
export function inCalendar(column: AnyPgColumn, calendarId: string | null): SQL {
  return calendarId === null ? isNull(column) : eq(column, calendarId);
}
