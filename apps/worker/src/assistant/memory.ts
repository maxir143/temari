import type { AssistantContext } from '@temari/core';

type VocabEntry = { key: string; label: string };

/**
 * In-session compaction, Claude-Code style: durable facts as short fragments that are
 * appended to the session after a turn and fed back to the context builder. Deterministic
 * on purpose — no extra model call, so a turn stays one request.
 * shortcut: deterministic extraction, add a model summarizer when a session outgrows these fields.
 */
export function durableFacts(context: AssistantContext, vocabulary: VocabEntry[] = []): string[] {
  const labels = new Map(vocabulary.map((entry) => [entry.key, entry.label]));
  const label = (key: string): string | null => labels.get(key) ?? null;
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

  // Enum qualification keys speak the account's words; free text stays raw.
  const operation = text(qualification.operation);
  if (operation) {
    const l = label(`operation.${operation}`);
    if (l) facts.push(`operación: ${l}`);
  }
  const kind = text(qualification.kind);
  if (kind) {
    const l = label(`kind.${kind}`);
    if (l) facts.push(`tipo: ${l}`);
  }
  const subtype = text(qualification.subtype);
  if (subtype) {
    // Subtype vocabulary keys are per kind (`subtype.<kind>.<subtype>`); a unique
    // suffix resolves the label, an ambiguous one stays raw.
    const matches = [...labels.entries()].filter(([key]) =>
      key.startsWith('subtype.') && key.endsWith(`.${subtype}`));
    facts.push(matches.length === 1 ? `subtipo: ${matches[0]![1]}` : `subtipo: ${subtype}`);
  }
  const use = text(qualification.use);
  if (use) {
    const l = label(`use.${use}`);
    if (l) facts.push(`uso: ${l}`);
  }
  const bedroomsMin = qualification.bedrooms_min;
  if (typeof bedroomsMin === 'number') {
    facts.push(`${label('spec.bedrooms') ?? 'recámaras'} mínimo: ${bedroomsMin}`);
  }
  const bathroomsMin = qualification.bathrooms_min;
  if (typeof bathroomsMin === 'number') {
    facts.push(`${label('spec.bathrooms') ?? 'baños'} mínimo: ${bathroomsMin}`);
  }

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
