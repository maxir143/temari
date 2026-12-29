import { leadInterestSave } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { leadInterests, leads } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';
import {
  accountPropertyIdById,
  assertAssistantStateAllows,
  assertLeadStageOpen,
} from './appointment-shared.ts';

const ACTOR_TYPES = ['assistant', 'api_key', 'operator'] as const;

/** Internal case-file memory: no outbox event, no host notification. */
export const leadInterestSaveHandler: Handler = async (tx, input, ctx) => {
  const parsed = leadInterestSave.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (!(ACTOR_TYPES as readonly string[]).includes(ctx.actor.type)) {
    throw new CommandError('forbidden');
  }
  const accountId = ctx.accountId;
  const now = new Date();

  const [lead] = await tx
    .select({
      id: leads.id,
      stage: leads.stage,
      assistantState: leads.assistantState,
    })
    .from(leads)
    .where(and(eq(leads.id, parsed.lead_id), eq(leads.accountId, accountId)))
    .limit(1)
    .for('update');
  if (!lead) throw new CommandError('invalid_input', 'lead not found');

  if (ctx.actor.type === 'assistant') {
    assertLeadStageOpen(lead);
    assertAssistantStateAllows(lead, true);
  }

  const propertyId = await accountPropertyIdById(tx, accountId, parsed.property_id, ctx.inventoryScope);
  const time = parsed.kind === 'interested' ? { interestedAt: now } : { offeredAt: now };
  await tx.insert(leadInterests)
    .values({ accountId, leadId: lead.id, propertyId, ...time, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({
      target: [leadInterests.accountId, leadInterests.leadId, leadInterests.propertyId],
      set: { ...time, updatedAt: now },
    });

  return { output: { lead_id: lead.id, property_id: propertyId }, events: [] };
};
