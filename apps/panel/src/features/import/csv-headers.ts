/**
 * Réplica del parseo de encabezados de la API (RFC 4180, coma como separador):
 * el asistente necesita las columnas antes del primer `csv.preview`, que exige
 * un mapeo. Solo la primera fila.
 */
export function parseHeaderRow(text: string): string[] {
  const source = text.startsWith('\uFEFF') ? text.slice(1) : text;
  const headers: string[] = [];
  let field = '';
  let quoted = false;

  for (let i = 0; i < source.length; i += 1) {
    const char = source[i]!;
    if (quoted) {
      if (char === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
      continue;
    }
    if (char === ',') {
      headers.push(field);
      field = '';
      continue;
    }
    if (char === '\r' || char === '\n') break;
    field += char;
  }
  headers.push(field);
  if (headers.every((header) => header === '')) return [];

  // La API renombra encabezados repetidos (name, name_2): espejarlo alinea las columnas.
  const seen = new Set<string>();
  return headers.map((header) => {
    if (!seen.has(header)) {
      seen.add(header);
      return header;
    }
    let suffix = 2;
    while (seen.has(`${header}_${suffix}`)) suffix += 1;
    const renamed = `${header}_${suffix}`;
    seen.add(renamed);
    return renamed;
  });
}
