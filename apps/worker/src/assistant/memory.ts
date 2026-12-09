import type { AssistantContext } from '@temari/core';

/**
 * In-session compaction, Claude-Code style: durable facts as short fragments that are
 * appended to the session after a turn and fed back to the context builder. Deterministic
 * on purpose — no extra model call, so a turn stays one request.
 * shortcut: deterministic extraction, add a model summarizer when a session outgrows these fields.
 */
export function durableFacts(context: AssistantContext): string[] {
  const qualification = context.lead.qualification;
  const text = (value: unknown): string | null =>
    typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
  const amount = (value: unknown): string | null =>
    typeof value === 'number' ? value.toLocaleString('es-MX') : null;

  const facts: string[] = [];
  const currency = text(qualification.currency);
  const suffix = currency ? ` ${currency}` : '';
  const min = amount(qualification.budget_min);
  const max = amount(qualification.budget_max);
  if (min && max) facts.push(`presupuesto: ${min}–${max}${suffix}`);
  else if (max) facts.push(`presupuesto máximo: ${max}${suffix}`);
  else if (min) facts.push(`presupuesto mínimo: ${min}${suffix}`);

  const zone = text(qualification.zone);
  if (zone) facts.push(`zona de interés: ${zone}`);
  const timing = text(qualification.timing);
  if (timing) facts.push(`momento de la compra o renta: ${timing}`);
  const propertyType = text(qualification.property_type);
  if (propertyType) facts.push(`tipo de inmueble: ${propertyType}`);

  if (context.lead.stage !== 'new') facts.push(`etapa del lead: ${context.lead.stage}`);
  if (context.lead.assistantState === 'handoff') facts.push('derivado a un agente humano');
  return facts.slice(0, 10);
}
