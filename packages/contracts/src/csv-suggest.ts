import { CSV_TARGET_FIELDS, type CsvMapping, type CsvTarget } from './commands/csv.ts';

/**
 * Header spellings a target is usually written under, es-MX first. Shared by the
 * server (suggested template on upload) and the panel (preselected mapping rows).
 */
export const CSV_HEADER_SYNONYMS: Record<string, readonly string[]> = {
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

/** Case- and accent-insensitive header key: "Teléfono " and "TELEFONO" match. */
export function normalizeCsvHeader(text: string): string {
  return text.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

/**
 * One field per target a header matches by synonym, in target order; a header is
 * used once. Null when no header matches, because a mapping needs one field.
 */
export function suggestCsvMapping(target: CsvTarget, headers: string[]): CsvMapping | null {
  const used = new Set<string>();
  const fields: CsvMapping['fields'] = [];
  for (const field of CSV_TARGET_FIELDS[target]) {
    const synonyms = CSV_HEADER_SYNONYMS[field.path] ?? [];
    const column = headers.find(
      (header) => !used.has(header) && synonyms.includes(normalizeCsvHeader(header)),
    );
    if (column === undefined) continue;
    used.add(column);
    fields.push({ target: field.path, columns: [column], mode: 'single' });
  }
  return fields.length > 0 ? { fields } : null;
}
