import type { AssistantState, LeadMessage, Stage } from './types';

export const stageLabels: Record<Stage, string> = {
  new: 'Nuevo',
  contacted: 'Contactado',
  appointment: 'Cita',
  trash: 'Descartado',
};

export const assistantLabels: Record<AssistantState, string> = {
  active: 'Asistente activo',
  paused: 'En pausa',
  handoff: 'Con humano',
  opted_out: 'Dio de baja',
};

const relativeFormatter = new Intl.RelativeTimeFormat('es', { numeric: 'auto', style: 'short' });
const timeFormatter = new Intl.DateTimeFormat('es', { hour: '2-digit', minute: '2-digit' });
const dateFormatter = new Intl.DateTimeFormat('es', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  hour: '2-digit',
  minute: '2-digit',
});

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
  return timeFormatter.format(new Date(iso));
}

export function appointmentTime(iso: string): string {
  return dateFormatter.format(new Date(iso));
}

export function channelLabel(channel: string): string {
  if (channel === 'internal') return 'Conversación interna';
  if (channel === 'whatsapp') return 'WhatsApp';
  if (channel === 'sms') return 'SMS';
  if (channel === 'email') return 'Correo';
  return channel;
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
  if (actorType === 'user') return 'Tú';
  if (actorType === 'system') return 'sistema';
  if (actorType === 'integration') return 'integración';
  if (actorType === 'api_key') return 'API';
  return null;
}
