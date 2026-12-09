import {
  CSV_TARGET_FIELDS,
  type CsvMapping,
  type CsvSourceMode,
  type CsvTarget,
  type CsvTransform,
} from '@temari/contracts';

/** Una fila del mapeo es un campo de destino; `columns` vacío = sin mapear. */
export type FieldDraft = {
  target: string;
  /** Columnas de origen, en orden de prioridad: cadena y concatenación leen todas. */
  columns: string[];
  mode: CsvSourceMode;
  separator: string;
  transforms: CsvTransform[];
  defaultValue: string;
  nullIf: string;
};

export function emptyField(target: string): FieldDraft {
  return { target, columns: [], mode: 'single', separator: '', transforms: [], defaultValue: '', nullIf: '' };
}

/** Un encabezado real siempre gana; el mapa solo evita 200 selects a mano. */
const SYNONYMS: Record<string, string[]> = {
  name: ['nombre', 'name', 'nombre completo', 'titulo', 'title'],
  source_ref: ['referencia', 'ref', 'source_ref'],
  'contacts.phone': ['telefono', 'phone', 'celular', 'movil', 'whatsapp'],
  'contacts.email': ['correo', 'email', 'e-mail', 'mail'],
  'consent.marketing': ['consentimiento marketing', 'marketing'],
  'consent.whatsapp': ['consentimiento whatsapp', 'consentimiento'],
  'external.external_id': ['id externo', 'external_id', 'id'],
  kind: ['tipo', 'kind', 'tipo de propiedad'],
  subtype: ['subtipo', 'subtype'],
  status: ['estado', 'status'],
  latitude: ['latitud', 'latitude', 'lat'],
  longitude: ['longitud', 'longitude', 'lng', 'lon'],
  'operations.sale.price': ['precio', 'precio venta', 'price'],
  'operations.sale.currency': ['moneda', 'moneda venta', 'currency'],
  'operations.rental.price': ['precio renta', 'precio alquiler', 'rent price'],
  'operations.rental.currency': ['moneda renta', 'moneda alquiler', 'rent currency'],
};

function normalize(text: string): string {
  return text.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

/** Una fila por campo de destino, con la columna que coincide con su nombre preseleccionada. */
export function fieldsForTarget(target: CsvTarget, columns: string[]): FieldDraft[] {
  const used = new Set<string>();
  return CSV_TARGET_FIELDS[target].map((field) => {
    const synonyms = SYNONYMS[field.path] ?? [];
    const column = columns.find((header) => !used.has(header) && synonyms.includes(normalize(header)));
    if (column !== undefined) used.add(column);
    return { ...emptyField(field.path), columns: column === undefined ? [] : [column] };
  });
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
      separator: field.separator ?? '',
      transforms: field.transforms ?? [],
      defaultValue: field.default ?? '',
      nullIf: (field.nullIf ?? []).join(', '),
    };
  });
}

function nullIfValues(field: FieldDraft): string[] {
  return field.nullIf
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
    .slice(0, 20);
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
  }
  return issues;
}

export function buildMapping(fields: FieldDraft[]): CsvMapping {
  return {
    fields: fields
      .filter((field) => field.columns.length > 0)
      .filter((field) => transformIssues(field.transforms).length === 0)
      .map((field) => {
        const nullIf = nullIfValues(field);
        // `single` guarda solo la columna elegida; el resto de modos respeta el orden.
        const columns = field.mode === 'single' ? field.columns.slice(0, 1) : field.columns;
        return {
          target: field.target,
          columns,
          mode: field.mode,
          ...(field.mode === 'concat' ? { separator: field.separator } : {}),
          ...(field.transforms.length > 0 ? { transforms: field.transforms } : {}),
          ...(field.defaultValue !== '' ? { default: field.defaultValue } : {}),
          ...(nullIf.length > 0 ? { nullIf } : {}),
        };
      }),
  };
}

/** Una columna de origen es obligatoria, y concatenar necesita dos y un separador. */
export function sourceIssues(field: FieldDraft): string[] {
  if (field.columns.length === 0) return [];
  if (field.mode === 'concat') {
    if (field.columns.length < 2) return ['Concatenar necesita al menos dos columnas.'];
    if (field.separator === '') return ['Indica el separador de las columnas concatenadas.'];
  }
  return [];
}

/** Problemas que bloquean la vista previa: origen y transformaciones incompletos, o nada mapeado. */
export function mappingIssues(fields: FieldDraft[]): string[] {
  const issues: string[] = [];
  for (const field of fields) {
    if (field.columns.length === 0) continue;
    for (const issue of [...sourceIssues(field), ...transformIssues(field.transforms)]) {
      issues.push(`${field.target}: ${issue}`);
    }
  }
  if (!fields.some((field) => field.columns.length > 0)) {
    issues.push('Asigna al menos una columna a un campo de destino.');
  }
  return issues;
}

export function fieldLabel(target: CsvTarget, path: string): string {
  return CSV_TARGET_FIELDS[target].find((field) => field.path === path)?.label ?? path;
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
};
