import {
  csvFileGet,
  csvFileList,
  csvFileSetStrategy,
  csvFileUpload,
  csvFileTest,
  csvTransformPreview,
  type CsvDelimiter,
  type CsvDuplicateStrategy,
  type CsvFileStatus,
  type CsvLoadState,
  type CsvMapping,
  type CsvTarget,
} from '@temari/contracts';
import type { z } from 'zod';
import { command, query } from '../../lib/api';

// Los tipos de la página son los del contrato: si el backend cambia, el panel no compila.
export type { CsvDelimiter, CsvDuplicateStrategy, CsvFileStatus, CsvLoadState };
export type CsvFile = z.output<(typeof csvFileList)['output']>['items'][number];
export type CsvFileRow = z.output<(typeof csvFileGet)['output']>['rows'][number];
export type CsvFileDetail = z.output<(typeof csvFileGet)['output']>;
export type CsvUploadResult = z.output<(typeof csvFileUpload)['output']>;
export type CsvTestResult = z.output<(typeof csvFileTest)['output']>;
export type CsvPreviewResult = z.output<(typeof csvTransformPreview)['output']>;

export function uploadCsvFile(input: {
  name: string;
  category: CsvTarget;
  csv: string;
  delimiter?: CsvDelimiter;
}) {
  return command('csv_file.upload', input);
}

/** Obligatorio antes de cargar: guarda el veredicto y el mapeo probado en el archivo. */
export function testCsvFile(input: { file_id: string; mapping: CsvMapping; seed?: number }) {
  return command('csv_file.test', input);
}

export function startCsvFile(fileId: string) {
  return command('csv_file.start', { file_id: fileId });
}

export function retryCsvFile(fileId: string, scope: 'failed' | 'all') {
  return command('csv_file.retry', { file_id: fileId, scope });
}

/** Qué hacer con una fila cuyo contacto ya pertenece a un lead; solo antes de cargar. */
export function setCsvFileStrategy(fileId: string, duplicate_strategy: CsvDuplicateStrategy) {
  return command(csvFileSetStrategy.name, { file_id: fileId, duplicate_strategy });
}

export function previewCsvFile(input: {
  file_id: string;
  mapping: CsvMapping;
  seed: number;
  offset: number;
  size: number;
  trace: boolean;
}) {
  return command('csv.transform_preview', input);
}

export function fetchCsvFiles() {
  return query('csv_file.list', {});
}

export function fetchCsvFile(input: {
  file_id: string;
  state?: CsvLoadState;
  cursor?: string;
  limit?: number;
}) {
  return query('csv_file.get', input);
}
