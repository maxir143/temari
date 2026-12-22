import {
  CSV_HEADER_SYNONYMS,
  CSV_TARGET_FIELDS,
  type CsvTarget,
  type CsvTargetField,
} from '@temari/contracts';

/**
 * Plantillas descargables. El encabezado de cada campo es su primer sinónimo
 * español (`CSV_HEADER_SYNONYMS`), que es lo que el servidor reconoce al subir
 * el archivo: la plantilla vuelve auto-mapeada 1:1, sin tocar el mapeo. Dos
 * filas de ejemplo con valores realistas.
 */
const EXAMPLES: Record<CsvTarget, Record<string, [string, string]>> = {
  lead: {
    name: ['Ana Gómez Ruiz', 'Carlos Pérez'],
    ref_id: ['web-2026-001', 'meta-2026-042'],
    'contacts.phone': ['+34600111222', '+5215512345678'],
    'contacts.email': ['ana.gomez@example.com', 'carlos.perez@example.com'],
  },
  property: {
    ref_id: ['PISO-001', 'CASA-014'],
    kind: ['piso', 'casa'],
    subtype: ['ático', 'independiente'],
    use: ['residencial', 'residencial'],
    name: ['Piso luminoso en Malasaña', 'Casa con jardín en La Moraleja'],
    description: ['Reformado, ascensor y balcón', 'Dos plantas y jardín privado'],
    active: ['disponible', 'vendido'],
    'location.latitude': ['40.4262', '40.4592'],
    'location.longitude': ['-3.7042', '-3.6431'],
    'location.address': ['Calle Fuencarral 24, Madrid', 'Calle del Olmo 7, Madrid'],
    'location.state': ['Comunidad de Madrid', 'Comunidad de Madrid'],
    'location.city': ['Madrid', 'Madrid'],
    'location.neighborhood': ['Malasaña', 'La Moraleja'],
    'financials.sale.price': ['285000', '895000'],
    'financials.sale.currency': ['EUR', 'EUR'],
    'financials.rental.price': ['1450', '3200'],
    'financials.rental.currency': ['EUR', 'EUR'],
    'specs.bedrooms': ['2', '4'],
    'specs.bathrooms': ['1', '3'],
    'specs.half_bathrooms': ['0', '1'],
    'specs.parking_spaces': ['0', '2'],
    'specs.built_area': ['62', '210'],
    'specs.lot_area': ['', '500'],
    'specs.year_built': ['1963', '2001'],
  },
};

/** Sin ejemplo propio, el tipo del campo decide un valor creíble. */
function fallback(field: CsvTargetField): string {
  if (field.type === 'number') return '0';
  if (field.type === 'boolean') return 'true';
  return `ejemplo ${field.label.toLowerCase()}`;
}

function example(target: CsvTarget, field: CsvTargetField, row: 0 | 1): string {
  return EXAMPLES[target][field.path]?.[row] ?? fallback(field);
}

function cell(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

function header(field: CsvTargetField): string {
  return CSV_HEADER_SYNONYMS[field.path]?.[0] ?? field.path;
}

export function buildTemplateCsv(target: CsvTarget): string {
  const fields = CSV_TARGET_FIELDS[target];
  const lines = [
    fields.map(header).join(','),
    fields.map((field) => cell(example(target, field, 0))).join(','),
    fields.map((field) => cell(example(target, field, 1))).join(','),
  ];
  return lines.join('\n');
}

export function templateFileName(target: CsvTarget): string {
  return `plantilla-${target === 'lead' ? 'leads' : 'propiedades'}.csv`;
}

export function downloadTemplate(target: CsvTarget): void {
  const blob = new Blob([buildTemplateCsv(target)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = templateFileName(target);
  link.click();
  URL.revokeObjectURL(url);
}
