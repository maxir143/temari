/**
 * Los encabezados se leen en el panel porque `csv_file.upload` solo devuelve la
 * plantilla sugerida, no las columnas: el selector de origen las necesita antes
 * de mandar cualquier mapeo. Réplica de `packages/core/src/ingestion/csv-parse.ts`
 * (RFC 4180, mismo renombre de encabezados repetidos). Si el parseo del núcleo
 * cambia, esta copia cambia con él.
 */
export type CsvDelimiter = ',' | ';' | '\t';

/** Misma heurística que `detectDelimiter` del núcleo: español usa `;`, pegar usa tab. */
export function detectDelimiter(input: string): CsvDelimiter {
  const text = input.startsWith('\uFEFF') ? input.slice(1) : input;
  const counts: Record<CsvDelimiter, number> = { ',': 0, ';': 0, '\t': 0 };
  let quoted = false;
  let content = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]!;
    if (char === '"') {
      if (quoted && text[i + 1] === '"') {
        i += 1;
        content = true;
        continue;
      }
      quoted = !quoted;
      content = true;
      continue;
    }
    if (quoted) {
      content = true;
      continue;
    }
    if (char === '\r' || char === '\n') {
      if (content) break;
      continue;
    }
    if (char === ',' || char === ';' || char === '\t') counts[char] += 1;
    if (char.trim() !== '') content = true;
  }

  const best = (Object.keys(counts) as CsvDelimiter[]).reduce((winner, candidate) =>
    counts[candidate] > counts[winner] ? candidate : winner);
  return counts[best] > 0 ? best : ',';
}

/** Encabezados de la primera fila, con los repetidos renombrados (`name`, `name_2`). */
export function parseHeaderRow(text: string, delimiter: CsvDelimiter = detectDelimiter(text)): string[] {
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
    if (char === delimiter) {
      headers.push(field);
      field = '';
      continue;
    }
    if (char === '\r' || char === '\n') break;
    field += char;
  }
  headers.push(field);
  if (headers.every((header) => header === '')) return [];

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
