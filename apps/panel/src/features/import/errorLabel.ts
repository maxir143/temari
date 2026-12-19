const PATH_LABELS: Record<string, string> = {
  mapping: 'la asignación de columnas',
  lead: 'lead',
  phone: 'teléfono',
  email: 'correo',
  name: 'nombre',
  price: 'precio',
  currency: 'moneda',
  kind: 'tipo',
};

/** Errores de zod cuyo motivo apunta al mapeo de columnas, no a los datos cargados. */
export function isMappingError(text: string | null): boolean {
  if (text === null) return false;
  try {
    const parsed: unknown = JSON.parse(text);
    return (
      Array.isArray(parsed) &&
      parsed.length > 0 &&
      parsed.every((entry) =>
        entry !== null &&
        typeof entry === 'object' &&
        Array.isArray((entry as { path?: unknown }).path) &&
        String((entry as { path: unknown[] }).path[0]) === 'mapping',
      )
    );
  } catch {
    return false;
  }
}

const EXPECTED_LABELS: Record<string, string> = {
  object: 'objeto',
  string: 'texto',
  number: 'número',
  boolean: 'sí/no',
  array: 'lista',
};

function capitalize(line: string): string {
  return line.charAt(0).toUpperCase() + line.slice(1);
}

type ZodIssue = {
  code?: unknown;
  expected?: unknown;
  received?: unknown;
  message?: unknown;
  path?: unknown;
};

function isZodIssue(value: unknown): value is ZodIssue {
  return value !== null && typeof value === 'object' && Array.isArray((value as ZodIssue).path);
}

/** Errores de zod en JSON → texto legible; el motivo en texto libre pasa sin cambios. */
export function errorLabel(text: string | null): string {
  if (text === null) return '—';
  if (isMappingError(text)) return 'Las columnas del archivo no coinciden con el mapeo';
  try {
    const parsed: unknown = JSON.parse(text);
    if (
      Array.isArray(parsed) &&
      parsed.length > 0 &&
      parsed.every((entry) => entry && typeof entry === 'object' && Array.isArray((entry as { path?: unknown }).path))
    ) {
      const paths = parsed
        .map((entry) =>
          (entry as { path: unknown[] }).path
            .map(String)
            .map((seg) => PATH_LABELS[seg] ?? seg)
            .join('.'),
        )
        .filter(Boolean);
      if (paths.length > 0) {
        return `Formato de datos inválido en ${[...new Set(paths)].join(', ')}`;
      }
    }
  } catch {
    // Motivo en texto libre, no JSON.
  }
  return text;
}

/** Cada issue de zod → una línea `<campo>: <mensaje>` en español; el texto libre pasa sin cambios. */
export function errorDetail(text: string): string[] {
  try {
    const parsed: unknown = JSON.parse(text);
    if (Array.isArray(parsed) && parsed.length > 0 && parsed.every(isZodIssue)) {
      return parsed.map((issue) => {
        const path = issue.path as unknown[];
        if (String(path[0]) === 'mapping') {
          return 'Asignación de columnas: no coinciden con el archivo. Corrige el mapeo.';
        }
        const campo = path
          .map((segment) => PATH_LABELS[String(segment)] ?? String(segment))
          .join(' › ');
        const message = typeof issue.message === 'string' ? issue.message : '';
        let detail = message;
        switch (issue.code) {
          case 'invalid_type':
            detail = issue.received === 'undefined'
              ? 'falta el dato'
              : `tipo de dato incorrecto (se esperaba ${EXPECTED_LABELS[String(issue.expected)] ?? String(issue.expected)})`;
            break;
          case 'too_small':
            detail = 'valor demasiado corto o pequeño';
            break;
          case 'too_big':
            detail = 'valor demasiado largo o grande';
            break;
          case 'invalid_format':
          case 'invalid_string':
            detail = 'formato inválido';
            break;
          case 'invalid_value':
          case 'invalid_enum_value':
            detail = 'valor no permitido';
            break;
        }
        return capitalize(`${campo}: ${detail}`);
      });
    }
  } catch {
    // Motivo en texto libre, no JSON.
  }
  return [capitalize(text)];
}
