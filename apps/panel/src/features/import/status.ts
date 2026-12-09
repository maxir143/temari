/** Variantes de `Badge` que usa la página; la unión evita depender de su tipo interno. */
type ChipVariant = 'default' | 'secondary' | 'destructive' | 'outline';
import type { CsvFile, CsvFileStatus, CsvLoadState, CsvTestResult } from './api';

export const FILE_STATUS_LABELS: Record<CsvFileStatus, string> = {
  pending_mapping: 'Pendiente de mapeo',
  loading: 'Cargando',
  loaded: 'Cargada',
  partial: 'Parcial',
  failed: 'Fallida',
};

export const FILE_STATUS_VARIANTS: Record<CsvFileStatus, ChipVariant> = {
  pending_mapping: 'outline',
  loading: 'outline',
  loaded: 'default',
  partial: 'secondary',
  failed: 'destructive',
};

export const LOAD_STATE_LABELS: Record<CsvLoadState, string> = {
  pending: 'En cola',
  loaded: 'Cargada',
  failed: 'Fallida',
};

export const LOAD_STATE_VARIANTS: Record<CsvLoadState, ChipVariant> = {
  pending: 'outline',
  loaded: 'default',
  failed: 'destructive',
};

/** La carga asíncrona terminó: el archivo ya no se está procesando. */
export function isSettled(status: CsvFileStatus): boolean {
  return status === 'loaded' || status === 'partial' || status === 'failed';
}

/** El servidor también lo exige: sin prueba superada no se arranca la carga. */
export function startBlockedReason(test: CsvTestResult | null): string | null {
  if (!test) return 'Prueba la importación antes de cargarla.';
  if (!test.passed) return 'Hay filas con errores: corrige el mapeo y vuelve a probar.';
  return null;
}

/** Resumen guardado por la última prueba, si la hubo. */
export function testSummaryLabel(file: CsvFile): string | null {
  if (file.test_state === 'untested' || !file.test_summary) return null;
  const { tested, error_rows } = file.test_summary;
  const rows = `${tested} ${tested === 1 ? 'fila probada' : 'filas probadas'}`;
  const errors = `${error_rows.length} ${error_rows.length === 1 ? 'con errores' : 'con errores'}`;
  return `Prueba: ${rows} · ${errors}.`;
}

export function countsLabel(loaded: number, failed: number): string {
  const parts = [`${loaded} ${loaded === 1 ? 'cargada' : 'cargadas'}`];
  if (failed > 0) parts.push(`${failed} ${failed === 1 ? 'fallida' : 'fallidas'}`);
  return parts.join(' · ');
}

/** Fecha corta y estable para la lista; el formato largo vive en el detalle. */
export function shortDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('es-ES', { day: '2-digit', month: 'short', year: 'numeric' });
}
