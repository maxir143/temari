import { availabilitySet } from '@temari/contracts';
import { eq } from 'drizzle-orm';
import { agentAvailability } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import type { Handler } from '../pipeline.ts';

function assertTimezone(timezone: string): void {
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: timezone });
  } catch {
    throw new CommandError('invalid_input', 'invalid timezone');
  }
}

export const availabilitySetHandler: Handler = async (tx, input, ctx) => {
  const parsed = availabilitySet.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  const accountId = ctx.accountId;
  assertTimezone(parsed.timezone);

  const slots = [...parsed.slots].sort(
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

  await tx.delete(agentAvailability)
    .where(eq(agentAvailability.accountId, accountId));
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
