import {
  leadCsvMapping,
  leadIngest,
  propertyUpsert,
  vocabularyLookup,
  type VocabularyKey,
} from '@temari/contracts';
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

/** An offerable vendor status word makes the property active; any other non-empty value deactivates it. */
const ACTIVE_WORDS = new Set([
  'active', 'activo', 'activa', 'available', 'disponible', 'true', 'si', 'sí', '1', 'yes',
]);

/** A price cell saying the price is on request maps to the flag, never an invented number. */
const PRICE_ON_REQUEST = /^(a consultar|consultar|precio a consultar|on request|poa)$/i;

/** An explicit private word makes the address private, an explicit public word publishes it;
  * anything else omits the flag so a feed never changes the panel-managed choice. */
const PRIVATE_TRUE = new Set(['true', 'si', 'sí', '1', 'yes', 'privada', 'private']);
const PRIVATE_FALSE = new Set(['false', 'no', '0', 'publica', 'pública', 'public']);

const SPEC_PATHS = [
  'bedrooms', 'bathrooms', 'half_bathrooms', 'parking_spaces',
  'built_area', 'lot_area', 'year_built',
] as const;

/**
 * `terreno`/`casa` resolve as kind labels; `departamento` only as a unit subtype → unit.
 * A subtype word shared by two kinds (`residencial`) infers nothing and is refused.
 */
function propertyKind(value: string | undefined): PropertyInput['kind'] {
  const text = value ?? '';
  const exact = vocabularyLookup(text, { domain: 'kind' });
  const keys = exact.length > 0
    ? exact
    : vocabularyLookup(text).filter((key) => key.startsWith('subtype.'));
  const kinds = [...new Set(keys.map((key) => key.split('.')[1]))];
  if (kinds.length === 0) throw new Error(`unknown property kind: ${text}`);
  if (kinds.length > 1) throw new Error(`ambiguous property kind: ${text}`);
  return kinds[0] as PropertyInput['kind'];
}

function vocabularyDomainValue(key: VocabularyKey | undefined): string | undefined {
  return key?.split('.').at(-1);
}

function numberValue(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const text = textValue(value);
  if (!text) return undefined;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** Property neutral shape: vendor status becomes the active flag and kind a core enum before upsert. */
export function csvPropertyMapper(payload: unknown): PropertyInput {
  const { values, row_index } = valuesPayloadSchema.parse(payload);

  const name = textValue(values.name);
  if (!name) throw new Error('no property name');
  const kind = propertyKind(textValue(values.kind));

  // Unknown subtype/use wording never refuses a row: it lands in the description.
  const extras: string[] = [];
  const subtypeText = textValue(values.subtype);
  const subtype = subtypeText
    ? vocabularyDomainValue(vocabularyLookup(subtypeText, { domain: `subtype.${kind}` })[0])
    : undefined;
  if (subtypeText && subtype === undefined) extras.push(subtypeText);
  const useText = textValue(values.use);
  const use = useText
    ? vocabularyDomainValue(vocabularyLookup(useText, { domain: 'use' })[0]) as PropertyInput['use']
    : undefined;
  if (useText && use === undefined) extras.push(useText);
  const description = textValue(values.description);
  const fullDescription = extras.length > 0
    ? [description, extras.join('; ')].filter(Boolean).join(' — ')
    : description;

  // `applyMapping` builds nested objects for dotted targets, not literal dotted keys.
  const financials = record(values.financials);
  const operations: NonNullable<PropertyInput['financials']>['operations'] = [];
  for (const type of ['sale', 'rental'] as const) {
    const operation = record(financials?.[type]);
    const priceText = textValue(operation?.price);
    const price = numberValue(operation?.price);
    if (price === undefined && !(priceText && PRICE_ON_REQUEST.test(priceText))) continue;
    const currency = textValue(operation?.currency)?.toUpperCase();
    if (!currency || currency.length !== 3) throw new Error(`${type} needs a 3-letter currency`);
    operations.push(
      price !== undefined
        ? { type, price, price_on_request: false, currency, price_basis: 'total' as const }
        : { type, price_on_request: true, currency, price_basis: 'total' as const },
    );
  }

  // The fee maps to a monthly maintenance_fee charge; without its own currency it
  // borrows the sale (or rental) currency of the same row, and with neither it is skipped.
  const charges: NonNullable<PropertyInput['financials']>['charges'] = [];
  const fee = record(financials?.maintenance_fee);
  const feeAmount = numberValue(fee?.amount);
  if (feeAmount !== undefined) {
    const ownCurrency = textValue(fee?.currency)?.toUpperCase();
    const currency = ownCurrency && ownCurrency.length === 3 ? ownCurrency : operations[0]?.currency;
    if (currency) {
      charges.push({ kind: 'maintenance_fee', amount: feeAmount, currency, period: 'month' });
    }
  }

  const specValues = record(values.specs);
  const specs: NonNullable<PropertyInput['specs']> = [];
  for (const key of SPEC_PATHS) {
    const value = numberValue(specValues?.[key]);
    if (value !== undefined) specs.push({ key, scope: 'unit', value, unit: undefined });
  }

  const locationValues = record(values.location);
  const latitude = numberValue(locationValues?.latitude);
  const longitude = numberValue(locationValues?.longitude);
  const address = textValue(locationValues?.address);
  // parse_bool produces a real boolean; it must reach the flag without going through textValue
  const privateRaw = locationValues?.address_private;
  const privateText = typeof privateRaw === 'boolean' ? undefined : textValue(privateRaw)?.toLowerCase();
  // shortcut: a lone coordinate is dropped instead of stored; upgrade when a source pairs coords loosely
  const location: PropertyInput['location'] = {
    ...(latitude !== undefined && longitude !== undefined
      ? { latitude, longitude }
      : {}),
    ...(address ? { address } : {}),
    ...(typeof privateRaw === 'boolean'
      ? { address_private: privateRaw }
      : privateText !== undefined && PRIVATE_TRUE.has(privateText)
        ? { address_private: true }
        : privateText !== undefined && PRIVATE_FALSE.has(privateText)
          ? { address_private: false }
          : {}),
  };

  const externalValues = record(values.external);
  const externalId = textValue(externalValues?.external_id) ?? `csv:${row_index}`;
  // parse_bool produces a real boolean; it must reach the flag without going through textValue
  const activeRaw = values.active;
  const activeText = typeof activeRaw === 'boolean' ? undefined : textValue(activeRaw);

  return {
    external: {
      source: 'csv',
      external_id: externalId,
      observed_at: new Date().toISOString(),
    },
    kind,
    ...(subtype ? { subtype } : {}),
    ...(use ? { use } : {}),
    name,
    ...(fullDescription ? { description: fullDescription } : {}),
    // Empty/missing omits the flag: an update keeps the stored one, a creation defaults to inactive.
    ...(typeof activeRaw === 'boolean'
      ? { active: activeRaw }
      : activeText !== undefined ? { active: ACTIVE_WORDS.has(activeText.toLowerCase()) } : {}),
    ...(Object.keys(location).length > 0 ? { location } : {}),
    // without offer columns the operations key is omitted: an absent offer list must not
    // reach core as an explicit [] and clear the stored offers on a charge-only import
    ...(operations.length > 0 || charges.length > 0
      ? {
        financials: {
          ...(operations.length > 0 ? { operations } : {}),
          ...(charges.length > 0 ? { charges } : {}),
        },
      }
      : {}),
    ...(specs.length > 0 ? { specs } : {}),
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
