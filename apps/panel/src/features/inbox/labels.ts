import { vocabularyLookup, type MessageCategory } from '@temari/contracts';
import { formatDateTime, formatTime } from '../../lib/dates';
import type { AssistantState, Lead, LeadMessage, Stage } from './types';

export const stageLabels: Record<Stage, string> = {
  new: 'Nuevo',
  contacted: 'Contactado',
  appointment: 'Cita',
  trash: 'Descartado',
  discarded: 'Descartado por el asistente',
};

export const assistantLabels: Record<AssistantState, string> = {
  active: 'Asistente activo',
  paused: 'En pausa',
  handoff: 'Con humano',
  opted_out: 'Dio de baja',
};

export const takeoverLeadCopy = 'Tomaste el control: responde desde tu sistema conectado. El asistente no conversa con el lead hasta que lo reactives.';

export const takeoverChatCopy = 'Tomaste el control de este lead: el asistente no responde hasta que lo reactives desde Conversaciones. Si está escuchando, puede mover o cancelar una visita y te avisa.';

export const tagLabels: Record<Lead['tags'][number], string> = {
  complaint: 'Queja',
  legal: 'Legal',
  broker: 'Corredor',
  seller: 'Vendedor',
};

export const mediaTypeLabels: Record<LeadMessage['attachments'][number]['type'], string> = {
  image: 'Imagen',
  audio: 'Audio',
  video: 'Video',
  web_page: 'Página web',
  file: 'Archivo',
};

export const callDirections: Record<string, string> = {
  inbound: 'Entrante',
  outbound: 'Saliente',
};

export const stageActionLabels = {
  discard: 'Descartar lead',
  reopen: 'Reabrir lead',
  book: 'Agendar visita',
  trashed: 'Lead descartado',
} as const;

export const appointmentDurationOptions = [30, 60, 90, 120] as const;

export const visitOutcomeLabels: Record<'held' | 'no_show', string> = {
  held: 'Asistió',
  no_show: 'No asistió',
};

export const messageCategoryLabels: Record<MessageCategory, string> = {
  first_contact: 'Primer contacto',
  reply: 'Respuesta',
  follow_up: 'Seguimiento',
  visit_reminder: 'Recordatorio de visita',
  rebook: 'Reagendar visita',
  handoff: 'Traspaso a humano',
  email: 'Correo',
};

export const replyQuoteLabel = 'Respuesta a';

export function editedLabel(version: number): string {
  return `Editado · v${version}`;
}

const relativeFormatter = new Intl.RelativeTimeFormat('es', { numeric: 'auto', style: 'short' });

const units: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 24 * 60 * 60],
  ['month', 30 * 24 * 60 * 60],
  ['week', 7 * 24 * 60 * 60],
  ['day', 24 * 60 * 60],
  ['hour', 60 * 60],
  ['minute', 60],
];

export function relativeTime(iso: string): string {
  const seconds = (new Date(iso).getTime() - Date.now()) / 1000;
  const magnitude = Math.abs(seconds);
  const [unit, size] = units.find(([, size]) => magnitude >= size) ?? ['second', 1];
  return relativeFormatter.format(Math.round(seconds / size), unit);
}

export function messageTime(iso: string): string {
  return formatTime(iso);
}

export function appointmentTime(iso: string): string {
  return formatDateTime(iso);
}

export function channelLabel(channel: string, service?: string | null): string | null {
  if (service) return service;
  if (channel === 'chat') return 'Chat';
  if (channel === 'email') return 'Correo';
  if (channel === 'voice') return 'Voz';
  return null;
}

const statusLabels: Record<string, string> = {
  queued: 'en cola',
  sending: 'enviando',
  sent: 'enviado',
  delivered: 'entregado',
  read: 'leído',
  failed: 'falló',
};

export function statusLabel(message: LeadMessage): string | null {
  if (message.direction !== 'outbound') return null;
  return statusLabels[message.status] ?? message.status;
}

export function whoLabel(actorType: string | undefined): string | null {
  if (!actorType) return null;
  if (actorType === 'assistant') return 'Asistente';
  if (actorType === 'operator') return 'Operador';
  if (actorType === 'system' || actorType === 'api_key') return 'Sistema';
  if (actorType === 'integration') return 'Integración';
  return null;
}

export function leadMessageLabel(leadName: string | null | undefined): string {
  const first = leadName?.trim().split(/\s+/)[0];
  return first || 'Lead';
}

export function propertyTypeLabel(value: string, label: (key: string) => string): string {
  const keys = /^(kind|subtype)\./.test(value) ? [value] : vocabularyLookup(value);
  const key = keys.find((item) => item.startsWith('subtype.'))
    ?? keys.find((item) => item.startsWith('kind.'));
  const resolved = key && label(key) !== key ? label(key) : value;
  return resolved.charAt(0).toLocaleUpperCase('es') + resolved.slice(1);
}
