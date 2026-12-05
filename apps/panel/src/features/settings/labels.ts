import type { connectionList } from '@temari/contracts';
import type { z } from 'zod';
import type { CountryCode } from '../../lib/timezones';

export type ConnectionItem = z.output<typeof connectionList.output>['items'][number];

export const roleLabels: Record<'owner' | 'admin' | 'agent', string> = {
  owner: 'Propietario',
  admin: 'Administrador',
  agent: 'Agente',
};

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
