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

/** Texto de ayuda bajo el estado del archivo; `null` cuando el estado se explica solo. */
export const FILE_STATUS_HELP: Record<CsvFileStatus, string | null> = {
  pending_mapping: 'Falta asignar columnas. Abre el archivo para mapearlas.',
  loading: 'En cola: empieza a cargarse en unos segundos.',
  loaded: null,
  partial: 'Se cargaron algunas filas. Revisa el motivo de las fallidas.',
  failed: 'Ninguna fila se cargó. Revisa el motivo de cada fila.',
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
  if (error_rows.length === 0) {
    return `Sin errores de mapeo en la prueba (${tested} ${tested === 1 ? 'fila' : 'filas'}).`;
  }
  return `La prueba encontró ${error_rows.length} ${error_rows.length === 1 ? 'error' : 'errores'} de mapeo.`;
}

/** Filas que ya existían de una importación anterior: el servidor las omite al subir. */
export function duplicatesLabel(count: number): string {
  return count === 1
    ? '1 fila ya estaba importada antes y se omitió'
    : `${count} filas ya estaban importadas antes y se omitieron`;
}

/** Celda de filas del historial: sin conteos aún dice "Sin procesar", nunca "0 cargadas de 0". */
export function fileRowsLabel(file: CsvFile): string {
  const unprocessed = file.status === 'pending_mapping'
    || (file.loaded_count === 0 && file.failed_count === 0);
  const counts = file.row_count === 0 && file.duplicate_count > 0
    ? null
    : unprocessed
      ? `Sin procesar · ${file.row_count} ${file.row_count === 1 ? 'fila' : 'filas'}`
      : `${countsLabel(file.loaded_count, file.failed_count)} de ${file.row_count}`;
  const duplicates = file.duplicate_count > 0 ? duplicatesLabel(file.duplicate_count) : null;
  return [counts, duplicates].filter(Boolean).join(' · ');
}

export function countsLabel(loaded: number, failed: number): string {
  const parts = [`${loaded} ${loaded === 1 ? 'cargada' : 'cargadas'}`];
  if (failed > 0) parts.push(`${failed} ${failed === 1 ? 'fallida' : 'fallidas'}`);
  return parts.join(' · ');
}

