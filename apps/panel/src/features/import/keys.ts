import type { CsvTarget } from '@temari/contracts';
import { query } from '../../lib/api';

export const importKeys = {
  mappings: ['import', 'mappings'] as const,
  preview: (key: string) => ['import', 'preview', key] as const,
};

export function fetchCsvMappings(target?: CsvTarget) {
  return query('csv_mapping.list', target ? { target } : {});
}
