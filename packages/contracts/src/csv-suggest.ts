import { CSV_TARGET_FIELDS, type CsvMapping, type CsvTarget } from './commands/csv.ts';

/**
 * Header spellings a target is usually written under, es-MX first. Shared by the
 * server (suggested template on upload) and the panel (preselected mapping rows).
 */
export const CSV_HEADER_SYNONYMS: Record<string, readonly string[]> = {
  name: ['nombre', 'name', 'nombre completo', 'titulo', 'title'],
  ref_id: ['referencia', 'ref', 'ref_id', 'source_ref', 'id externo', 'external_id', 'id'],
  'contacts.phone': ['telefono', 'phone', 'celular', 'movil', 'whatsapp'],
  'contacts.email': ['correo', 'email', 'e-mail', 'mail'],
  kind: ['tipo de propiedad', 'tipo', 'kind'],
  subtype: ['subtipo', 'subtype', 'clase'],
  use: ['uso', 'destino'],
  description: ['descripcion', 'detalles'],
  active: ['activo', 'active', 'status'],
  'location.latitude': ['latitud', 'latitude', 'lat'],
  'location.longitude': ['longitud', 'longitude', 'lng', 'lon'],
  'location.address': ['direccion', 'ubicacion', 'address'],
  'location.address_private': ['direccion privada', 'privada'],
  'location.state': ['estado', 'provincia', 'comunidad autonoma', 'state', 'province', 'autonomous community'],
  'location.city': ['ciudad', 'municipio', 'alcaldia', 'localidad', 'city', 'municipality', 'town'],
  'location.neighborhood': ['colonia', 'barrio', 'vecindario', 'neighborhood', 'neighbourhood', 'district'],
  'financials.sale.price': ['precio', 'precio venta', 'price'],
  'financials.sale.currency': ['moneda', 'moneda venta', 'currency'],
  'financials.rental.price': ['precio renta', 'precio alquiler', 'rent price'],
  'financials.rental.currency': ['moneda renta', 'moneda alquiler', 'rent currency'],
  'financials.maintenance_fee.amount': ['mantenimiento', 'cuota mantenimiento', 'gastos de comunidad'],
  'financials.maintenance_fee.currency': ['moneda mantenimiento', 'moneda cuota mantenimiento'],
  'specs.bedrooms': ['recamaras', 'dormitorios', 'habitaciones'],
  'specs.bathrooms': ['banos', 'banos completos'],
  'specs.half_bathrooms': ['medios banos', 'medio bano', 'aseos'],
  'specs.parking_spaces': ['estacionamientos', 'plazas de garaje', 'cajones'],
  'specs.built_area': ['m2 construidos', 'm² construidos', 'superficie construida'],
  'specs.lot_area': ['superficie de terreno', 'terreno'],
  'specs.year_built': ['ano de construccion', 'antiguedad'],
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
