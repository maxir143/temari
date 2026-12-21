import { callLog } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { activities, leads } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import { cleanMetadata } from '../metadata.ts';
import type { Handler } from '../pipeline.ts';

const ACTOR_TYPES = ['api_key', 'operator'] as const;

export const callLogHandler: Handler = async (tx, input, ctx) => {
  const parsed = callLog.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (!(ACTOR_TYPES as readonly string[]).includes(ctx.actor.type)) throw new CommandError('forbidden');
  const accountId = ctx.accountId;

  const [lead] = await tx
    .select({ id: leads.id })
    .from(leads)
    .where(and(eq(leads.id, parsed.lead_id), eq(leads.accountId, accountId)))
    .limit(1);
  if (!lead) throw new CommandError('invalid_input', 'lead not found');

  if (parsed.ref_source !== undefined && parsed.ref_id !== undefined) {
    const [stored] = await tx
      .select({ id: activities.id })
      .from(activities)
      .where(and(
        eq(activities.accountId, accountId),
        eq(activities.refSource, parsed.ref_source),
        eq(activities.refId, parsed.ref_id),
      ))
      .limit(1);
    if (stored) {
      return { output: { activity_id: stored.id, created: false }, events: [] };
    }
  }

  const startsAt = new Date(parsed.started_at);
  const endsAt = parsed.duration_seconds === undefined
    ? null
    : new Date(startsAt.getTime() + parsed.duration_seconds * 1000);
  const activityId = newId();
  await tx.insert(activities).values({
    id: activityId,
    accountId,
    leadId: lead.id,
    kind: 'call',
    status: 'done',
    startsAt,
    endsAt,
    performedBy: parsed.performed_by ?? null,
    direction: parsed.direction,
    note: parsed.note ?? null,
    metadata: cleanMetadata(parsed.metadata),
    refSource: parsed.ref_source ?? null,
    refId: parsed.ref_id ?? null,
    createdBy: ctx.actor,
  });

  return {
    output: { activity_id: activityId, created: true },
    events: [],
  };
};
