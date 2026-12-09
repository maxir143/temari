import { leadCsvMapping, leadIngest, propertyUpsert } from '@temari/contracts';
import { z } from 'zod';

type LeadInput = ReturnType<typeof leadIngest.input.parse>;
type Contact = LeadInput['contacts'][number];
type PropertyInput = ReturnType<typeof propertyUpsert.input.parse>;

const legacyPayloadSchema = z.object({
  row: z.record(z.string(), z.string()),
  mapping: leadCsvMapping,
});

/**
 * Map `{ row, mapping }` from a legacy `lead.import_csv` inbound record to a lead.ingest input.
 * shortcut: the legacy payload shape survives only for records stored before the csv_file.* pipeline, drop it once no pending inbound record carries `mapping`.
 */
export function csvMapper(payload: unknown): LeadInput {
  const { row, mapping } = legacyPayloadSchema.parse(payload);

  const fullName = (mapping.name && row[mapping.name])
    || [mapping.first_name, mapping.last_name]
      .filter((header): header is string => header !== undefined)
      .map((header) => row[header])
      .filter(Boolean)
      .join(' ');

  const contacts: Contact[] = [];
  for (const [headers, kind] of [
    [mapping.phones, 'phone'],
    [mapping.emails, 'email'],
  ] as const) {
    for (const header of headers) {
      const value = row[header];
      if (!value?.trim()) continue;
      contacts.push({ kind, value, label: header.toLowerCase() });
    }
  }
  if (contacts.length === 0) throw new Error('sin teléfono ni correo');

  const attributes: Record<string, unknown> = {};
  for (const header of mapping.attributes) {
    if (Object.hasOwn(row, header)) attributes[header] = row[header];
  }

  return {
    ...(fullName ? { name: fullName } : {}),
    contacts,
    source: 'csv',
    attributes,
  };
}

const valuesPayloadSchema = z.object({
  row_index: z.number().int().min(1),
  target: z.enum(['lead', 'property']),
  values: z.record(z.string(), z.unknown()),
});

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function textValue(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

function contactValues(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(contactValues);
  const text = textValue(value);
  return text ? [text] : [];
}

/** Lead neutral shape from already-mapped CSV values. */
export function csvLeadMapper(payload: unknown): LeadInput {
  const { values } = valuesPayloadSchema.parse(payload);

  const contacts: Contact[] = [];
  for (const [kind, value] of [
    ['phone', values.contacts && record(values.contacts)?.phone],
    ['email', values.contacts && record(values.contacts)?.email],
  ] as const) {
    for (const entry of contactValues(value)) contacts.push({ kind, value: entry });
  }
  if (contacts.length === 0) throw new Error('sin teléfono ni correo');

  const consent = record(values.consent);
  return {
    ...(textValue(values.name) ? { name: textValue(values.name) } : {}),
    ...(textValue(values.source_ref) ? { source_ref: textValue(values.source_ref) } : {}),
    ...(record(values.attributes) ? { attributes: record(values.attributes) } : {}),
    ...(consent && Object.keys(consent).length > 0
      ? {
        consent: {
          ...(typeof consent.marketing === 'boolean' ? { marketing: consent.marketing } : {}),
          ...(typeof consent.whatsapp === 'boolean' ? { whatsapp: consent.whatsapp } : {}),
        },
      }
      : {}),
    contacts,
    source: 'csv',
  };
}

const PROPERTY_KIND: Record<string, PropertyInput['kind']> = {
  terrain: 'terrain',
  terreno: 'terrain',
  house: 'house',
  casa: 'house',
  building: 'building',
  edificio: 'building',
  unit: 'unit',
  departamento: 'unit',
  piso: 'unit',
};

const PROPERTY_STATUS: Record<string, NonNullable<PropertyInput['status']>> = {
  available: 'available',
  disponible: 'available',
  active: 'available',
  activo: 'available',
  reserved: 'reserved',
  reservado: 'reserved',
  closed: 'closed',
  cerrado: 'closed',
  sold: 'closed',
  vendido: 'closed',
  draft: 'draft',
  borrador: 'draft',
};

function propertyKind(value: string | undefined): PropertyInput['kind'] {
  const kind = value ? PROPERTY_KIND[value.toLowerCase()] : undefined;
  if (!kind) throw new Error(`unknown property kind: ${value ?? ''}`);
  return kind;
}

/**
 * The preserved metadata dump is arbitrary CSV columns; `property.upsert` takes
 * at most 12 scalar entries. Non-scalars become JSON text, the raw row keeps the rest.
 * shortcut: only the first 12 unmapped columns reach external metadata, widen the
 * contract when a full column dump has to be queryable.
 */
function propertyMetadata(value: unknown): NonNullable<PropertyInput['external']>['metadata'] {
  const out: Record<string, string | number | boolean> = {};
  for (const [key, entry] of Object.entries(record(value) ?? {}).slice(0, 12)) {
    const name = key.slice(0, 40);
    if (typeof entry === 'string') out[name] = entry.slice(0, 500);
    else if (typeof entry === 'number' || typeof entry === 'boolean') out[name] = entry;
    else if (entry !== null && entry !== undefined) out[name] = JSON.stringify(entry).slice(0, 500);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function numberValue(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const text = textValue(value);
  if (!text) return undefined;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** Property neutral shape: vendor status and kind become core enums before upsert. */
export function csvPropertyMapper(payload: unknown): PropertyInput {
  const { values, row_index } = valuesPayloadSchema.parse(payload);

  const name = textValue(values.name);
  if (!name) throw new Error('no property name');
  const kind = propertyKind(textValue(values.kind));

  const operations: PropertyInput['operations'] = [];
  const operationsValues = record(values.operations);
  for (const type of ['sale', 'rental'] as const) {
    const operation = record(operationsValues?.[type]);
    const price = numberValue(operation?.price);
    if (price === undefined) continue;
    const currency = textValue(operation?.currency)?.toUpperCase();
    if (!currency || currency.length !== 3) throw new Error(`${type} needs a 3-letter currency`);
    operations.push({ type, price, currency });
  }

  const externalValues = record(values.external);
  const externalId = textValue(externalValues?.external_id) ?? `csv:${row_index}`;
  const metadata = propertyMetadata(values.metadata);
  const status = textValue(values.status);

  return {
    external: {
      source: 'csv',
      external_id: externalId,
      observed_at: new Date().toISOString(),
      ...(metadata ? { metadata } : {}),
    },
    kind,
    ...(textValue(values.subtype) ? { subtype: textValue(values.subtype) } : {}),
    name,
    status: status ? (PROPERTY_STATUS[status.toLowerCase()] ?? 'draft') : 'draft',
    ...(numberValue(values.latitude) !== undefined ? { latitude: numberValue(values.latitude)! } : {}),
    ...(numberValue(values.longitude) !== undefined ? { longitude: numberValue(values.longitude)! } : {}),
    ...(operations.length > 0 ? { operations } : {}),
  };
}

/**
 * The CSV source has two payload shapes: the unified `csv.import` one (mapped
 * values plus `target`) and the legacy `lead.import_csv` one (row plus mapping).
 */
export function csvSourceMapper(
  payload: unknown,
): { lead: LeadInput } | { property: PropertyInput } {
  const target = valuesPayloadSchema.safeParse(payload);
  if (target.success) {
    return target.data.target === 'property'
      ? { property: csvPropertyMapper(payload) }
      : { lead: csvLeadMapper(payload) };
  }
  return { lead: csvMapper(payload) };
}
