const dateFormatter = new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'short', year: 'numeric' });
const dateTimeFormatter = new Intl.DateTimeFormat('es-MX', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const timeFormatter = new Intl.DateTimeFormat('es-MX', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function parse(value: string | Date): Date | null {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** "18 dic 2026" (es-MX, 24h). */
export function formatDate(value: string | Date): string {
  const date = parse(value);
  return date ? dateFormatter.format(date) : '—';
}

/** "18 dic 2026, 19:04" (es-MX, 24h). */
export function formatDateTime(value: string | Date): string {
  const date = parse(value);
  return date ? dateTimeFormatter.format(date) : '—';
}

/** "19:04" (es-MX, 24h). */
export function formatTime(value: string | Date): string {
  const date = parse(value);
  return date ? timeFormatter.format(date) : '—';
}
