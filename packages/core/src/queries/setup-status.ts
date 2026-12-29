import { setupStatus } from '@temari/contracts';
import { and, eq, isNull } from 'drizzle-orm';
import {
  agentAvailability,
  csvFiles,
  leads,
  modelSlots,
  webhookSubscriptions,
} from '../db/schema.ts';
import type { QueryHandler } from './pipeline.ts';

const STEP_ORDER = [
  'model_configured',
  'availability_set',
  'webhook_created',
  'first_lead',
] as const;

type StepKey = (typeof STEP_ORDER)[number];

/** Every step is read from real account state, never from an agent-marked flag. */
export const setupStatusHandler: QueryHandler = async (tx, input, ctx) => {
  setupStatus.input.parse(input);
  const accountId = ctx.accountId;

  const [chatSlot] = await tx
    .select({ slot: modelSlots.slot })
    .from(modelSlots)
    .where(and(eq(modelSlots.accountId, accountId), eq(modelSlots.slot, 'chat')))
    .limit(1);
  const [availability] = await tx
    .select({ id: agentAvailability.id })
    .from(agentAvailability)
    .where(and(eq(agentAvailability.accountId, accountId), isNull(agentAvailability.calendarId)))
    .limit(1);
  const [webhook] = await tx
    .select({ id: webhookSubscriptions.id })
    .from(webhookSubscriptions)
    .where(and(
      eq(webhookSubscriptions.accountId, accountId),
      isNull(webhookSubscriptions.deletedAt),
    ))
    .limit(1);
  const [lead] = await tx
    .select({ id: leads.id })
    .from(leads)
    .where(eq(leads.accountId, accountId))
    .limit(1);
  // An uploaded CSV counts even before its rows load: the tenant did import.
  const [file] = await tx
    .select({ id: csvFiles.id })
    .from(csvFiles)
    .where(eq(csvFiles.accountId, accountId))
    .limit(1);

  const done: Record<StepKey, boolean> = {
    model_configured: chatSlot !== undefined,
    availability_set: availability !== undefined,
    webhook_created: webhook !== undefined,
    first_lead: lead !== undefined || file !== undefined,
  };
  const hints: Record<StepKey, string> = {
    model_configured: 'Store a chat model with secret.set and model_slot.set.',
    availability_set: 'Define availability with availability.set.',
    webhook_created: 'Create a webhook with webhook.create.',
    first_lead: 'Load your first lead with lead.ingest or csv_file.upload.',
  };

  const steps = STEP_ORDER.map((key) => ({
    key,
    done: done[key],
    hint: hints[key],
  }));

  return {
    steps,
    next_step: steps.find((step) => !step.done)?.key ?? null,
  };
};
