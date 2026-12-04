import { availabilityList } from '@temari/contracts';
import { and, asc, eq } from 'drizzle-orm';
import { agentAvailability } from '../db/schema.ts';
import type { QueryHandler } from './pipeline.ts';

export const availabilityListHandler: QueryHandler = async (tx, input, ctx) => {
  const parsed = availabilityList.input.parse(input);
  const filters = [eq(agentAvailability.accountId, ctx.accountId)];
  if (parsed.user_id) filters.push(eq(agentAvailability.userId, parsed.user_id));

  const rows = await tx
    .select({
      userId: agentAvailability.userId,
      weekday: agentAvailability.weekday,
      start: agentAvailability.startMinute,
      end: agentAvailability.endMinute,
      timezone: agentAvailability.timezone,
    })
    .from(agentAvailability)
    .where(and(...filters))
    .orderBy(
      asc(agentAvailability.weekday),
      asc(agentAvailability.startMinute),
      asc(agentAvailability.userId),
      asc(agentAvailability.id),
    );

  return {
    items: rows.map((row) => ({
      user_id: row.userId,
      weekday: row.weekday,
      start: row.start,
      end: row.end,
      timezone: row.timezone,
    })),
  };
};
