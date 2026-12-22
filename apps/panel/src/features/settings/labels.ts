import {
  FOLLOW_UP_PRESETS,
  OFFERS_MODES,
  PACE_PRESETS,
  SCHEDULING_PRESETS,
  type AfterHandoff,
  type AssistantGoal,
  type AssistantTone,
  type FollowUpPreset,
  type HandoffMessageMode,
  type HandoffTrigger,
  type KnowledgeTopic,
  type OfferScope,
  type OffersMode,
  type Opener,
  type PacePreset,
  type RequiredField,
  type SchedulingPreset,
} from '@temari/contracts';
import type { connectionList } from '@temari/contracts';
import type { z } from 'zod';
import type { CountryCode } from '../../lib/timezones';

export type ConnectionItem = z.output<typeof connectionList.output>['items'][number];

export const topicLabels: Record<KnowledgeTopic, string> = {
  general: 'General',
  complaint: 'Quejas',
  legal: 'Legal',
};
export const topicOptions = Object.keys(topicLabels) as KnowledgeTopic[];

export const countryLabels: Record<CountryCode, string> = {
  MX: 'México',
  ES: 'España',
};

/** 0 is Sunday in the stored weekday, but the editor starts on Monday. */
export const weekdays = [
  { value: 1, label: 'Lunes' },
  { value: 2, label: 'Martes' },
  { value: 3, label: 'Miércoles' },
  { value: 4, label: 'Jueves' },
  { value: 5, label: 'Viernes' },
  { value: 6, label: 'Sábado' },
  { value: 0, label: 'Domingo' },
] as const;

export const startMinutes = Array.from({ length: 48 }, (_, index) => index * 30);
// 1440 means local midnight at the end of the day (see docs/domains/activities.md).
export const endMinutes = Array.from({ length: 48 }, (_, index) => (index + 1) * 30);

// Assistant knobs: numbers come from the contract preset constants, never hardcoded.
export const goalLabels: Record<AssistantGoal, string> = {
  book_visit: 'Agendar visita',
  qualify_only: 'Solo calificar',
  qualify_then_handoff: 'Calificar y pasar a un agente',
};

export const toneLabels: Record<AssistantTone, string> = {
  warm: 'Cálido',
  neutral: 'Neutral',
  formal: 'Formal (usted)',
};

export const requiredFieldLabels: Record<RequiredField, string> = {
  budget: 'Presupuesto',
  zone: 'Zona',
  timing: 'Momento',
  property_type: 'Tipo de inmueble',
  operation: 'Compra o renta',
};

export const handoffLabels: Record<HandoffTrigger, string> = {
  price_negotiation: 'Negocia el precio',
  financing: 'Pregunta por financiamiento',
  complaint: 'Quejas',
  legal: 'Preguntas legales',
};

export const handoffMessageModeLabels: Record<HandoffMessageMode, string> = {
  off: 'Sin mensaje',
  budget: 'Al agotar el límite de respuestas',
  always: 'En cada derivación',
};

export const openerLabels: Record<Opener, string> = {
  assistant: 'El asistente saluda primero',
  lead: 'Esperar el primer mensaje del lead',
};

export const offerScopeLabels: Record<OfferScope, string> = {
  inventory: 'Ofrecer otros inmuebles del inventario',
  listing: 'Solo el inmueble del contexto',
};

export const afterHandoffLabels: Record<AfterHandoff, string> = {
  listen: 'Seguir escuchando en silencio',
  off: 'Dejar de escuchar al derivar',
};

export const pacePresetLabels: Record<PacePreset, string> = {
  compact: `Compacto — hasta ${PACE_PRESETS.compact.replies_24h} respuestas al día`,
  standard: `Estándar — hasta ${PACE_PRESETS.standard.replies_24h} respuestas al día`,
  extended: `Extendido — hasta ${PACE_PRESETS.extended.replies_24h} respuestas al día. Más tokens`,
};

function followUpReminders(preset: { steps_hours: readonly number[] }): string {
  const days = preset.steps_hours.map((hours) => hours / 24);
  const listed = days.length > 1
    ? `${days.slice(0, -1).join(', ')} y ${days[days.length - 1]}`
    : String(days[0]);
  return `${days.length} recordatorios (días ${listed}) y luego pasa a un agente`;
}

export const followUpPresetLabels: Record<FollowUpPreset, string> = {
  off: 'Desactivado — el asistente no vuelve a escribir si el lead no responde',
  gentle: `Suave — ${followUpReminders(FOLLOW_UP_PRESETS.gentle)}`,
  standard: `Estándar — ${followUpReminders(FOLLOW_UP_PRESETS.standard)}`,
};

/** 120 → "2 h", 1440 → "24 h", 4320 → "3 días". */
function formatNotice(minutes: number): string {
  return minutes <= 1440 ? `${minutes / 60} h` : `${minutes / 1440} días`;
}

export const schedulingPresetLabels: Record<SchedulingPreset, string> = {
  same_day: `Mismo día — desde ${formatNotice(SCHEDULING_PRESETS.same_day.notice_minutes)}`,
  next_day: `Día siguiente — desde ${formatNotice(SCHEDULING_PRESETS.next_day.notice_minutes)}`,
  planned: `Planeada — desde ${formatNotice(SCHEDULING_PRESETS.planned.notice_minutes)}`,
};

export const offersLabels: Record<OffersMode, string> = {
  one: `${OFFERS_MODES.one.count} horario (agenda muy limitada)`,
  three: `${OFFERS_MODES.three.count} horarios`,
  five: `${OFFERS_MODES.five.count} franjas`,
  full_day: 'Día completo (franjas)',
};

export const requiredFields = Object.keys(requiredFieldLabels) as RequiredField[];
export const handoffTriggers = Object.keys(handoffLabels) as HandoffTrigger[];

export function formatMinute(minute: number): string {
  if (minute === 1440) return '24:00';
  return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
}

export function connectionSummary(items: ConnectionItem[]): string {
  if (items.length === 0) return 'Sin conexiones';
  return items
    .map((item) => item.external_ref_display
      ? `${item.label} · ${item.external_ref_display}`
      : item.label)
    .join(' · ');
}

export function connectionStatus(items: ConnectionItem[]): {
  label: string;
  variant: 'default' | 'secondary' | 'destructive';
} {
  if (items.some((item) => item.status === 'active')) {
    return { label: 'Conectado', variant: 'default' };
  }
  if (items.length > 0) {
    return { label: 'Requiere atención', variant: 'destructive' };
  }
  return { label: 'Sin conectar', variant: 'secondary' };
}
