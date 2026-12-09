import { setupStatus } from '@temari/contracts';
import { and, eq, isNull } from 'drizzle-orm';
import {
  agentAvailability,
  csvFiles,
  leads,
  modelSlots,
  setupState,
  webhookSubscriptions,
} from '../db/schema.ts';
import type { QueryHandler } from './pipeline.ts';

const STEP_ORDER = [
  'guide_started',
  'model_configured',
  'availability_set',
  'webhook_created',
  'first_lead',
  'key_exchanged',
] as const;

type StepKey = (typeof STEP_ORDER)[number];

/** Every step is read from real account state, never from an agent-marked flag. */
export const setupStatusHandler: QueryHandler = async (tx, input, ctx) => {
  setupStatus.input.parse(input);
  const accountId = ctx.accountId;

  const [state] = await tx
    .select()
    .from(setupState)
    .where(eq(setupState.accountId, accountId))
    .limit(1);
  const [chatSlot] = await tx
    .select({ slot: modelSlots.slot })
    .from(modelSlots)
    .where(and(eq(modelSlots.accountId, accountId), eq(modelSlots.slot, 'chat')))
    .limit(1);
  const [availability] = await tx
    .select({ id: agentAvailability.id })
    .from(agentAvailability)
    .where(eq(agentAvailability.accountId, accountId))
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
    guide_started: state !== undefined,
    model_configured: chatSlot !== undefined,
    availability_set: availability !== undefined,
    webhook_created: webhook !== undefined,
    first_lead: lead !== undefined || file !== undefined,
    key_exchanged: state?.exchangedAt != null,
  };
  const hints: Record<StepKey, string> = {
    guide_started: 'Arranca la guía con setup.start.',
    model_configured: 'Conecta tu proveedor y asigna el modelo del slot chat.',
    availability_set: 'Define los horarios en que el agente puede agendar.',
    webhook_created: 'Crea un webhook para recibir los eventos de tu cuenta.',
    first_lead: 'Carga tu primer lead con lead.ingest o sube un CSV en Importaciones.',
    key_exchanged: 'Una persona cambia la clave de configuración por una permanente.',
  };

  const steps = STEP_ORDER.map((key) => ({
    key,
    done: done[key],
    human_action: key === 'key_exchanged' && !done[key] ? '/ajustes/agente' : null,
    hint: hints[key],
  }));

  return {
    guide_started_at: state?.guideStartedAt.toISOString() ?? null,
    steps,
    next_step: steps.find((step) => !step.done)?.key ?? null,
  };
};
