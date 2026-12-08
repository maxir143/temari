import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { easybrokerMapper } from './mapper.ts';
import { EasyBrokerError } from './types.ts';

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
}

const propertyFixture = fixture('property');
const contactFixture = fixture('contact');
const requestFixture = fixture('contact-request');

describe('easybrokerMapper', () => {
  it('maps a property to a neutral upsert with deduped operations and numeric specs', () => {
    const result = easybrokerMapper(propertyFixture);
    expect('property' in result).toBe(true);
    if (!('property' in result)) return;
    const property = result.property;
    expect(property.external).toMatchObject({
      source: 'easybroker',
      external_id: 'EB-XXX123',
      observed_at: '2020-03-02T10:00:00.000Z',
      metadata: { scope: 'lifecycle' },
    });
    expect(property.kind).toBe('unit');
    expect(property.subtype).toBe('Departamento');
    expect(property.status).toBe('reserved');
    expect(property.location_labels).toEqual({ location: 'Condesa, Cuauhtemoc' });
    expect(property.operations).toEqual([
      { type: 'sale', price: 500000, currency: 'USD' },
      { type: 'rental', price: 900, currency: 'USD' },
    ]);
    expect(property.specs).toEqual([
      { scope: 'unit', key: 'bedrooms', value_number: 2 },
      { scope: 'unit', key: 'bathrooms', value_number: 2 },
      { scope: 'unit', key: 'parking_spaces', value_number: 1 },
      { scope: 'unit', key: 'construction_size', value_number: 120.5, unit: 'm2' },
      { scope: 'unit', key: 'age', value_number: 15, unit: 'years' },
    ]);
  });

  it('maps a temporary rental to rental with period terms when it is the only rental', () => {
    const result = easybrokerMapper({
      kind: 'property',
      property: {
        public_id: 'EB-TEMP',
        title: 'Temporary',
        operations: [{ type: 'temporary_rental', amount: 150, currency: 'USD', period: 'weekly' }],
      },
      listing_status: null,
    });
    expect('property' in result && result.property.operations).toEqual([
      { type: 'rental', price: 150, currency: 'USD', terms: 'temporary_rental: weekly' },
    ]);
  });

  it('maps documented property types and statuses to core vocabulary', () => {
    for (const [vendor, kind] of [
      ['Casa', 'house'],
      ['Terreno', 'terrain'],
      ['Edificio', 'building'],
      ['Unknown', 'unit'],
    ] as const) {
      const result = easybrokerMapper({
        kind: 'property',
        property: { public_id: 'EB-1', title: 'x', property_type: vendor },
        listing_status: { status: 'published', updated_at: '2020-01-01T00:00:00.000Z' },
      });
      expect('property' in result && result.property.kind).toBe(kind);
      expect('property' in result && result.property.status).toBe('available');
    }
    for (const [vendor, status] of [
      ['sold', 'closed'],
      ['rented', 'closed'],
      ['not_published', 'draft'],
      ['suspended', 'draft'],
      ['flagged', 'draft'],
      ['disapproved', 'draft'],
    ] as const) {
      const result = easybrokerMapper({
        kind: 'property',
        property: { public_id: 'EB-1', title: 'x' },
        listing_status: { status: vendor, updated_at: '2020-01-01T00:00:00.000Z' },
      });
      expect('property' in result && result.property.status).toBe(status);
    }
  });

  it('maps an undocumented listing status to draft instead of keeping a stale status', () => {
    const result = easybrokerMapper({
      kind: 'property',
      property: { public_id: 'EB-1', title: 'Casa' },
      listing_status: { status: 'pending', updated_at: '2026-01-01T00:00:00Z' },
    });
    expect('property' in result && result.property.status).toBe('draft');
  });

  it('omits status when this window has no listing status row', () => {
    const result = easybrokerMapper({
      kind: 'property',
      property: {
        public_id: 'EB-NO-STATUS', title: 'Casa', property_type: 'Casa',
        updated_at: '2026-01-01T00:00:00Z',
      },
      listing_status: null,
    });
    expect('property' in result && result.property).not.toHaveProperty('status');
  });

  it('keeps lifecycle freshness separate from property-detail freshness', () => {
    const result = easybrokerMapper({
      kind: 'property',
      property: { public_id: 'EB-1', title: 'Casa', updated_at: '2026-02-01T00:00:00Z' },
      listing_status: { status: 'published', updated_at: '2026-01-01T00:00:00Z' },
    });
    expect('property' in result && result.property.external?.observed_at).toBe('2026-01-01T00:00:00Z');
  });

  it('maps a contact to a lead with detail contacts and EB fields in attributes only', () => {
    const result = easybrokerMapper(contactFixture);
    expect('lead' in result).toBe(true);
    if (!('lead' in result)) return;
    const lead = result.lead;
    expect(lead).toMatchObject({
      name: 'John Smith',
      source: 'easybroker',
      source_ref: 'easybroker:contact:123',
      contacts: [
        { kind: 'phone', value: '5551111111' },
        { kind: 'phone', value: '5559090909' },
        { kind: 'email', value: 'other@example.com' },
        { kind: 'email', value: 'mail@example.com' },
      ],
    });
    expect(lead.attributes).toMatchObject({
      status: 'Contacted',
      probability: 'high',
      tags: ['priority', 'vip'],
      agent: 'Jane Johnson',
      source: 'mydomain.com',
      last_activity_at: '2020-03-01T23:26:53.402Z',
    });
    expect(lead).not.toHaveProperty('stage');
  });

  it('falls back to list-row phone and email', () => {
    const result = easybrokerMapper({
      kind: 'contact',
      contact: { id: 9, full_name: 'Ana Ruiz', phone: '5550000000', email: 'ana@example.com' },
    });
    expect('lead' in result && result.lead.contacts).toEqual([
      { kind: 'phone', value: '5550000000', label: 'phone' },
      { kind: 'email', value: 'ana@example.com', label: 'email' },
    ]);
  });

  it('maps a contact request to a lead with inquiry attributes', () => {
    const result = easybrokerMapper(requestFixture);
    expect('lead' in result).toBe(true);
    if (!('lead' in result)) return;
    expect(result.lead.source_ref).toBe('easybroker:contact_request:456');
    expect(result.lead.name).toBe('John Smith');
    expect(result.lead.attributes).toMatchObject({
      property_public_id: 'EB-XXX123',
      message: '¿Sigue disponible?',
      happened_at: '2020-03-03T12:00:00.000Z',
      source: 'website',
      status: 'Contacted',
    });
  });

  it('uses request-row identity when the contact detail is null', () => {
    const result = easybrokerMapper({
      kind: 'contact_request',
      request: {
        id: 7,
        contact_id: 5,
        full_name: 'Luis Paz',
        phone: '5552222222',
        property_public_id: 'EB-2',
      },
      contact: null,
    });
    expect('lead' in result && result.lead).toMatchObject({
      name: 'Luis Paz',
      source_ref: 'easybroker:contact_request:7',
      contacts: [{ kind: 'phone', value: '5552222222' }],
    });
  });

  it('throws a blocking error for agent-authored requests with null contact_id', () => {
    expect(() => easybrokerMapper({
      kind: 'contact_request',
      request: { id: 8, contact_id: null, name: 'Agent', phone: '5553333333' },
      contact: null,
    })).toThrow('agent-authored contact request');
  });

  it('throws EasyBrokerError on unknown or malformed envelopes', () => {
    for (const payload of [
      null,
      { kind: 'other', property: {} },
      { kind: 'property' },
      { kind: 'contact', contact: { id: 1 } },
    ]) {
      expect(() => easybrokerMapper(payload)).toThrow(EasyBrokerError);
    }
  });
});
