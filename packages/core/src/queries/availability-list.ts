import { availabilityList } from '@temari/contracts';
import { asc, eq } from 'drizzle-orm';
import { agentAvailability } from '../db/schema.ts';
import type { QueryHandler } from './pipeline.ts';

export const availabilityListHandler: QueryHandler = async (tx, input, ctx) => {
  availabilityList.input.parse(input);

  const rows = await tx
    .select({
      weekday: agentAvailability.weekday,
      start: agentAvailability.startMinute,
      end: agentAvailability.endMinute,
      timezone: agentAvailability.timezone,
    })
    .from(agentAvailability)
    .where(eq(agentAvailability.accountId, ctx.accountId))
    .orderBy(
      asc(agentAvailability.weekday),
      asc(agentAvailability.startMinute),
      asc(agentAvailability.id),
    );

  return {
    items: rows.map((row) => ({
      weekday: row.weekday,
      start: row.start,
      end: row.end,
      timezone: row.timezone,
    })),
  };
};
