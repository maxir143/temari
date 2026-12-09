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

/**
 * Resumen guardado por la última prueba, si la hubo. La prueba solo ve el mapeo:
 * sus errores son de mapeo, nunca las fallas de la carga asíncrona.
 */
export function testSummaryLabel(file: CsvFile): string | null {
  if (file.test_state === 'untested' || !file.test_summary) return null;
  const { tested, error_rows } = file.test_summary;
  const rows = `${tested} ${tested === 1 ? 'fila probada' : 'filas probadas'}`;
  if (error_rows.length === 0) return `Prueba: sin errores de mapeo en ${rows}.`;
  return `Errores de mapeo en la prueba: ${error_rows.length} de ${rows}.`;
}

/** Filas que ya existían de una importación anterior: el servidor las omite al subir. */
export function duplicatesLabel(count: number): string {
  return count === 1
    ? '1 fila ya estaba importada antes y se omitió'
    : `${count} filas ya estaban importadas antes y se omitieron`;
}

/** Celda de filas del historial: nunca "0 cargadas de 0" cuando todo vino duplicado. */
export function fileRowsLabel(file: CsvFile): string {
  const counts = file.row_count === 0 && file.duplicate_count > 0
    ? null
    : `${countsLabel(file.loaded_count, file.failed_count)} de ${file.row_count}`;
  const duplicates = file.duplicate_count > 0 ? duplicatesLabel(file.duplicate_count) : null;
  return [counts, duplicates].filter(Boolean).join(' · ');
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
