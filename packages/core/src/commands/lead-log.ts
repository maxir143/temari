import { leadLog as leadLogContract } from '@temari/contracts';
import { and, eq, inArray } from 'drizzle-orm';
import { leadLog, leads, properties } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import { cleanMetadata } from '../metadata.ts';
import type { Handler } from '../pipeline.ts';

const ACTOR_TYPES = ['api_key', 'operator'] as const;

/** Stored context only: no event, no assistant wake-up, no lead change. */
export const leadLogHandler: Handler = async (tx, input, ctx) => {
  const parsed = leadLogContract.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (!(ACTOR_TYPES as readonly string[]).includes(ctx.actor.type)) {
    throw new CommandError('forbidden');
  }
  const accountId = ctx.accountId;
  const now = new Date();

  const [lead] = await tx
    .select({ id: leads.id })
    .from(leads)
    .where(and(eq(leads.id, parsed.lead_id), eq(leads.accountId, accountId)))
    .limit(1);
  if (!lead) throw new CommandError('invalid_input', 'lead not found');

  if (parsed.ref_source !== undefined && parsed.ref_id !== undefined) {
    const [stored] = await tx
      .select({ id: leadLog.id })
      .from(leadLog)
      .where(and(
        eq(leadLog.accountId, accountId),
        eq(leadLog.refSource, parsed.ref_source),
        eq(leadLog.refId, parsed.ref_id),
      ))
      .limit(1);
    if (stored) {
      return { output: { log_id: stored.id, created: false }, events: [] };
    }
  }

  const occurredAt = new Date(parsed.occurred_at);
  if (occurredAt.getTime() > now.getTime() + 5 * 60_000) {
    throw new CommandError('invalid_input', 'occurred_at is too far in the future');
  }

  const propertyIds = parsed.property_ids ?? [];
  if (propertyIds.length > 0) {
    const owned = await tx
      .select({ id: properties.id })
      .from(properties)
      .where(and(
        eq(properties.accountId, accountId),
        inArray(properties.id, propertyIds),
      ));
    if (owned.length !== propertyIds.length) {
      throw new CommandError('invalid_input', 'property not found');
    }
  }

  const logId = newId();
  await tx.insert(leadLog).values({
    id: logId,
    accountId,
    leadId: lead.id,
    category: parsed.category,
    occurredAt,
    propertyIds,
    summary: parsed.summary ?? null,
    metadata: cleanMetadata(parsed.metadata),
    refSource: parsed.ref_source ?? null,
    refId: parsed.ref_id ?? null,
    createdBy: ctx.actor,
  });

  return { output: { log_id: logId, created: true }, events: [] };
};
