import {
  CSV_REQUIRED_GROUPS,
  CSV_TARGET_FIELDS,
  type CsvMapping,
  type CsvSeparator,
  type CsvSourceMode,
  type CsvTarget,
  type CsvTransform,
} from '@temari/contracts';

/** Una fila del mapeo es un campo de destino; sin columnas ni valor fijo = sin mapear. */
export type FieldDraft = {
  target: string;
  /** Columnas de origen, en orden de prioridad: cadena y concatenación leen todas. */
  columns: string[];
  mode: CsvSourceMode;
  /** Valor fijo de `constant`: se aplica a todas las filas sin leer columnas. */
  value: string;
  separator: CsvSeparator;
  transforms: CsvTransform[];
};

export function emptyField(target: string): FieldDraft {
  return { target, columns: [], mode: 'single', value: '', separator: ' ', transforms: [] };
}

/** Un campo está mapeado si lee una columna o si tiene un valor fijo no vacío. */
export function isMapped(field: FieldDraft): boolean {
  return field.mode === 'constant' ? field.value.trim() !== '' : field.columns.length > 0;
}

/** Una fila por campo de destino. El servidor sugiere el mapeo al subir el archivo. */
export function emptyFields(target: CsvTarget): FieldDraft[] {
  return CSV_TARGET_FIELDS[target].map((field) => emptyField(field.path));
}

/** Un mapeo guardado se aplica sobre las filas fijas de su tipo; lo demás queda sin mapear. */
export function fieldsFromMapping(target: CsvTarget, saved: CsvMapping): FieldDraft[] {
  const byTarget = new Map(saved.fields.map((field) => [field.target, field]));
  return CSV_TARGET_FIELDS[target].map((option) => {
    const field = byTarget.get(option.path);
    if (!field) return emptyField(option.path);
    return {
      target: option.path,
      // Un mapeo guardado antes de los modos de origen vuelve a "una columna".
      columns: field.columns ?? [],
      mode: field.mode ?? 'single',
      value: field.value ?? '',
      separator: field.separator ?? ' ',
      transforms: field.transforms ?? [],
    };
  });
}

/** Transformaciones a medio configurar: no se envían al servidor hasta completarse. */
export function transformIssues(transforms: CsvTransform[]): string[] {
  const issues: string[] = [];
  for (const transform of transforms) {
    if (transform.op === 'concat' && transform.from.length === 0) {
      issues.push('Elige al menos una columna para concatenar.');
    }
    if (transform.op === 'split' && !transform.separator) {
      issues.push('Indica el separador para dividir el valor.');
    }
    if (transform.op === 'replace' && !transform.find) {
      issues.push('Indica el texto que quieres reemplazar.');
    }
    if (transform.op === 'enum_remap' && Object.keys(transform.map).length === 0) {
      issues.push('Agrega al menos una equivalencia de valores.');
    }
    if (transform.op === 'default' && transform.value === '') {
      issues.push('Indica el valor por defecto.');
    }
    if (transform.op === 'empty_if' && transform.values.length === 0) {
      issues.push('Indica al menos un valor para tratar como vacío.');
    }
  }
  return issues;
}

export function buildMapping(fields: FieldDraft[]): CsvMapping {
  return {
    fields: fields
      .filter(isMapped)
      .filter((field) => transformIssues(field.transforms).length === 0)
      .map((field) => {
        if (field.mode === 'constant') {
          return {
            target: field.target,
            columns: [],
            mode: 'constant' as const,
            value: field.value,
            ...(field.transforms.length > 0 ? { transforms: field.transforms } : {}),
          };
        }
        // `single` guarda solo la columna elegida; el resto de modos respeta el orden.
        const columns = field.mode === 'single' ? field.columns.slice(0, 1) : field.columns;
        return {
          target: field.target,
          columns,
          mode: field.mode,
          ...(field.mode === 'concat' ? { separator: field.separator } : {}),
          ...(field.transforms.length > 0 ? { transforms: field.transforms } : {}),
        };
      }),
  };
}

/** Una columna de origen es obligatoria, y concatenar necesita dos. */
export function sourceIssues(field: FieldDraft): string[] {
  if (field.mode === 'constant' || field.columns.length === 0) return [];
  if (field.mode === 'concat' && field.columns.length < 2) {
    return ['Concatenar necesita al menos dos columnas.'];
  }
  return [];
}

/** Problemas que bloquean la vista previa: origen y transformaciones incompletos, o nada mapeado. */
export function mappingIssues(fields: FieldDraft[]): string[] {
  const issues: string[] = [];
  for (const field of fields) {
    if (!isMapped(field)) continue;
    for (const issue of [...sourceIssues(field), ...transformIssues(field.transforms)]) {
      issues.push(`${field.target}: ${issue}`);
    }
  }
  if (!fields.some(isMapped)) {
    issues.push('Asigna al menos una columna a un campo de destino.');
  }
  return issues;
}

export function fieldLabel(target: CsvTarget, path: string): string {
  return CSV_TARGET_FIELDS[target].find((field) => field.path === path)?.label ?? path;
}

/**
 * Campos requeridos que el mapeo actual no cubre: un grupo se cumple si alguna de
 * sus rutas está mapeada. El servidor rechaza la prueba por lo mismo.
 */
export function requiredGroupIssues(target: CsvTarget, fields: FieldDraft[]): string[] {
  const mapped = new Set(fields.filter(isMapped).map((field) => field.target));
  return CSV_REQUIRED_GROUPS.filter((group) => group.target === target)
    .filter((group) => !group.anyOf.some((path) => mapped.has(path)))
    .map((group) =>
      `Falta campo requerido: ${group.message} — mapea ${group.anyOf
        .map((path) => fieldLabel(target, path))
        .join(' o ')}`,
    );
}

/** Solo para elegir columnas de origen en `concat`. */
export function columnLabel(column: string): string {
  return column.trim() === '' ? '(columna sin nombre)' : column;
}

/** Nombre de cada modo de origen, tal como lo ve quien mapea. */
export const MODE_LABELS: Record<CsvSourceMode, string> = {
  single: 'Única',
  chain: 'Cadena de respaldo',
  concat: 'Concatenar',
  constant: 'Valor fijo',
};
