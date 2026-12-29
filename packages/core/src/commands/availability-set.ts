import { availabilitySet } from '@temari/contracts';
import { and, eq, isNull } from 'drizzle-orm';
import { agentAvailability } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import type { Handler } from '../pipeline.ts';

type Slot = { weekday: number; start_minute: number; end_minute: number };

export function assertTimezone(timezone: string): void {
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: timezone });
  } catch {
    throw new CommandError('invalid_input', 'invalid timezone');
  }
}

/** Sorts weekly slots and refuses an empty or overlapping one; shared with calendar.set. */
export function sortSlots<T extends Slot>(input: T[]): T[] {
  const slots = [...input].sort(
    (a, b) => a.weekday - b.weekday || a.start_minute - b.start_minute,
  );
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i]!;
    if (slot.start_minute >= slot.end_minute) {
      throw new CommandError('invalid_input', 'invalid slot');
    }
    if (i > 0) {
      const previous = slots[i - 1]!;
      if (previous.weekday === slot.weekday && slot.start_minute < previous.end_minute) {
        throw new CommandError('invalid_input', 'overlapping slots');
      }
    }
  }
  return slots;
}

export const availabilitySetHandler: Handler = async (tx, input, ctx) => {
  const parsed = availabilitySet.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  const accountId = ctx.accountId;
  assertTimezone(parsed.timezone);
  const slots = sortSlots(parsed.slots);

  // The default calendar only: named calendars keep their own hours.
  await tx.delete(agentAvailability)
    .where(and(eq(agentAvailability.accountId, accountId), isNull(agentAvailability.calendarId)));
  if (slots.length > 0) {
    await tx.insert(agentAvailability).values(slots.map((slot) => ({
      id: newId(),
      accountId,
      weekday: slot.weekday,
      startMinute: slot.start_minute,
      endMinute: slot.end_minute,
      timezone: parsed.timezone,
    })));
  }

  return { output: { slots: slots.length }, events: [] };
};
