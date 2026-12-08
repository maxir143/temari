import { leadIngest, propertyUpsert } from '@temari/contracts';
import { z } from 'zod';
import { EasyBrokerError, easybrokerEnvelope } from './types.ts';

type LeadInput = z.infer<typeof leadIngest.input>;
type PropertyInput = z.infer<typeof propertyUpsert.input>;

const KINDS: Record<string, PropertyInput['kind']> = {
  Departamento: 'unit',
  Casa: 'house',
  Terreno: 'terrain',
  Edificio: 'building',
};

const STATUSES: Record<string, PropertyInput['status']> = {
  published: 'available',
  reserved: 'reserved',
  sold: 'closed',
  rented: 'closed',
  not_published: 'draft',
  suspended: 'draft',
  flagged: 'draft',
  disapproved: 'draft',
};

const SPECS: Array<[string, string, string | undefined]> = [
  ['bedrooms', 'bedrooms', undefined],
  ['bathrooms', 'bathrooms', undefined],
  ['parking_spaces', 'parking_spaces', undefined],
  ['construction_size', 'construction_size', 'm2'],
  ['lot_size', 'lot_size', 'm2'],
  ['age', 'age', 'years'],
];

/** Map a stored raw envelope to one neutral command input; never emits EB vocabulary into core enums. */
export function easybrokerMapper(payload: unknown): { lead: LeadInput } | { property: PropertyInput } {
  const parsed = easybrokerEnvelope.safeParse(payload);
  if (!parsed.success) throw new EasyBrokerError('unsupported easybroker envelope');
  const envelope = parsed.data;
  try {
    switch (envelope.kind) {
      case 'property':
        return { property: mapProperty(envelope.property, envelope.listing_status) };
      case 'contact':
        return { lead: mapContact(envelope.contact) };
      case 'contact_request': {
        const request = envelope.request;
        if (isNil(request.contact_id)) throw new Error('agent-authored contact request');
        return { lead: mapContactRequest(request, envelope.contact) };
      }
    }
  } catch (error) {
    if (error instanceof Error && error.message === 'agent-authored contact request') throw error;
    if (error instanceof EasyBrokerError) throw error;
    throw new EasyBrokerError('easybroker payload could not be mapped');
  }
}

function mapProperty(
  property: Record<string, unknown>,
  listingStatus: { status: string; updated_at: string } | null | undefined,
): PropertyInput {
  const publicId = stringValue(property.public_id);
  if (!publicId) throw new EasyBrokerError('property missing public_id');
  const title = stringValue(property.title) || publicId;
  const kind = KINDS[stringValue(property.property_type)] ?? 'unit';
  // An undocumented vendor status must not leave a stale core status behind.
  const status = listingStatus ? STATUSES[listingStatus.status] ?? 'draft' : undefined;
  // Lifecycle and detail freshness arrive on separate streams: never merge their clocks.
  const updatedAt = stringValue(listingStatus?.updated_at) || stringValue(property.updated_at);

  const operations: NonNullable<PropertyInput['operations']> = [];
  const seen = new Set<string>();
  for (const raw of Array.isArray(property.operations) ? property.operations : []) {
    if (!isRecord(raw)) continue;
    const type = stringValue(raw.type);
    const temporary = type === 'temporary_rental';
    const mapped = temporary ? 'rental' : type;
    if (mapped !== 'sale' && mapped !== 'rental') continue;
    if (seen.has(mapped)) continue;
    const amount = numberValue(raw.amount);
    if (amount === undefined || amount < 0) continue;
    const currency = stringValue(raw.currency).toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) continue;
    seen.add(mapped);
    const period = stringValue(raw.period);
    operations.push({
      type: mapped,
      price: amount,
      currency,
      ...(temporary && period ? { terms: `temporary_rental: ${period}` } : {}),
    });
  }

  const specs: NonNullable<PropertyInput['specs']> = [];
  const seenSpecs = new Set<string>();
  for (const [vendorKey, key, unit] of SPECS) {
    const value = numberValue(property[vendorKey]);
    if (value === undefined) continue;
    const specKey = `unit:${key}`;
    if (seenSpecs.has(specKey)) continue;
    seenSpecs.add(specKey);
    specs.push({ scope: 'unit', key, value_number: value, ...(unit ? { unit } : {}) });
  }

  const location = stringValue(isRecord(property.location) ? property.location.name : property.location);
  const latitude = numberValue(isRecord(property.location) ? property.location.latitude : undefined);
  const longitude = numberValue(isRecord(property.location) ? property.location.longitude : undefined);

  return propertyUpsert.input.parse({
    external: {
      source: 'easybroker',
      external_id: publicId,
      ...(updatedAt ? { observed_at: updatedAt } : {}),
      ...(listingStatus ? { metadata: { scope: 'lifecycle' } } : {}),
    },
    kind,
    ...(stringValue(property.property_type) ? { subtype: stringValue(property.property_type) } : {}),
    name: title,
    // No status row in this window: keep whatever the stored property already has.
    ...(status ? { status } : {}),
    ...(latitude !== undefined ? { latitude } : {}),
    ...(longitude !== undefined ? { longitude } : {}),
    ...(location ? { location_labels: { location } } : {}),
    operations,
    specs,
  });
}

function mapContact(contact: Record<string, unknown>): LeadInput {
  const id = contact.id;
  if (isNil(id)) throw new EasyBrokerError('contact missing id');
  const name = stringValue(contact.full_name) || stringValue(contact.name) || undefined;
  const phones = contactPhones(contact);
  const emails = contactEmails(contact);
  const contacts = [
    ...phones.map((value) => ({ kind: 'phone' as const, value, label: 'phone' })),
    ...emails.map((value) => ({ kind: 'email' as const, value, label: 'email' })),
  ];
  return leadIngest.input.parse({
    ...(name ? { name } : {}),
    contacts,
    source: 'easybroker',
    source_ref: `easybroker:contact:${id}`,
    attributes: contactAttributes(contact),
  });
}

function mapContactRequest(
  request: Record<string, unknown>,
  contact: Record<string, unknown> | null,
): LeadInput {
  const id = request.id;
  if (isNil(id)) throw new EasyBrokerError('contact request missing id');
  const source = isRecord(contact) ? contact : request;
  const name = stringValue(source.full_name) || stringValue(source.name) || undefined;
  const phones = dedupe([...contactPhones(source), ...contactPhones(request)]);
  const emails = dedupe([...contactEmails(source), ...contactEmails(request)]);
  const contacts = [
    ...phones.map((value) => ({ kind: 'phone' as const, value, label: 'phone' })),
    ...emails.map((value) => ({ kind: 'email' as const, value, label: 'email' })),
  ];
  const attributes = {
    ...(isRecord(contact) ? contactAttributes(contact) : {}),
    property_public_id: stringValue(request.property_id) || stringValue(request.property_public_id) || null,
    message: stringValue(request.message) || null,
    happened_at: stringValue(request.happened_at) || null,
    source: stringValue(request.source) || null,
  };
  return leadIngest.input.parse({
    ...(name ? { name } : {}),
    contacts,
    source: 'easybroker',
    source_ref: `easybroker:contact_request:${id}`,
    attributes,
  });
}

function contactAttributes(contact: Record<string, unknown>): Record<string, unknown> {
  return {
    status: stringValue(contact.status) || null,
    probability: stringValue(contact.probability) || null,
    tags: Array.isArray(contact.tags) ? contact.tags.filter((tag): tag is string => typeof tag === 'string') : [],
    agent: isRecord(contact.agent)
      ? stringValue(contact.agent.full_name) || stringValue(contact.agent.name) || null
      : stringValue(contact.agent) || null,
    source: stringValue(contact.source) || null,
    last_activity_at: stringValue(contact.last_activity_at) || null,
  };
}

function contactPhones(contact: Record<string, unknown>): string[] {
  const values: string[] = [];
  if (Array.isArray(contact.phones)) {
    for (const phone of contact.phones) {
      const value = isRecord(phone) ? stringValue(phone.phone) || stringValue(phone.number) : stringValue(phone);
      if (value) values.push(value);
    }
  }
  const fallback = stringValue(contact.phone);
  if (fallback) values.push(fallback);
  return dedupe(values);
}

function contactEmails(contact: Record<string, unknown>): string[] {
  const values: string[] = [];
  if (Array.isArray(contact.emails)) {
    for (const email of contact.emails) {
      const value = isRecord(email) ? stringValue(email.email) || stringValue(email.value) : stringValue(email);
      if (value) values.push(value);
    }
  }
  const fallback = stringValue(contact.email);
  if (fallback) values.push(fallback);
  return dedupe(values);
}

function dedupe<T>(values: T[]): T[] {
  return [...new Set(values)];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNil(value: unknown): boolean {
  return value === null || value === undefined;
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function numberValue(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}
