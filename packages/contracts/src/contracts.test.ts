import { describe, expect, it } from 'vitest';
import { commands, events, queries } from './catalog.ts';
import { accountCreate, accountLeadRefPolicySet } from './commands/account.ts';
import { connectionCreate } from './commands/connection.ts';
import { CSV_REQUIRED_GROUPS, CSV_SEPARATOR_OPTIONS, csvFieldMapping } from './commands/csv.ts';
import { csvFileStart, csvFileTest, csvFileUpload } from './commands/csv-file.ts';
import { suggestCsvMapping } from './csv-suggest.ts';
import { PlaybookName } from './commands/assistant-config.ts';
import { leadIngest } from './commands/lead.ts';
import { leadGet } from './queries/lead-get.ts';
import { leadQualify } from './commands/assistant.ts';
import { messageDelivery, messageLog, messageReceive, messageReply } from './commands/message.ts';
import { MessageAttachment } from './message.ts';
import { propertySearch } from './queries/property.ts';
import { propertyUpsert } from './commands/property.ts';
import { KnowledgeTopic, knowledgeUpsert } from './commands/knowledge.ts';
import { knowledgeList, knowledgeSearch } from './queries/knowledge.ts';
import { projectUpsert } from './commands/project.ts';
import { vocabularySet } from './commands/vocabulary.ts';
import { ConnectionSource, Email, Metadata, MetadataPatch, RefId, RefSource } from './common.ts';
import { EventEnvelope } from './envelope.ts';

const propertyBase = {
  property_id: '018f0000-0000-7000-8000-00000000000a',
  kind: 'unit' as const,
  name: 'Depa Reforma',
};

const validEnvelope = {
  specversion: '1.0',
  id: 'evt_01J...',
  type: 'temari.account.created.v1',
  source: 'temari/accounts/018f0000-0000-7000-8000-000000000000',
  subject: 'account/018f0000-0000-7000-8000-000000000000',
  time: '2026-12-03T18:00:00Z',
  data: { name: 'Test' },
  temariactor: { type: 'assistant', id: 'assistant_01' },
  temaricorrelation: 'cmd_01J...',
};

describe('contracts', () => {
  it('accepts a valid event envelope', () => {
    expect(EventEnvelope.safeParse(validEnvelope).success).toBe(true);
  });

  it('rejects an event envelope with a bad type', () => {
    expect(EventEnvelope.safeParse({ ...validEnvelope, type: 'account.created' }).success).toBe(false);
  });

  it('uses envelope-valid type names in the event catalog', () => {
    for (const type of Object.keys(events)) {
      expect(EventEnvelope.shape.type.safeParse(type).success).toBe(true);
    }
  });

  it('gives every command and query a non-empty, non-restating description', () => {
    for (const [name, contract] of Object.entries({ ...commands, ...queries })) {
      const description = contract.description;
      expect(description.trim(), name).not.toBe('');
      expect(description.length, name).toBeLessThanOrEqual(240);
      expect(description.toLowerCase(), name).not.toContain('temari');
      // Restating the name is rejected: the first 3 words must not contain both name parts.
      const words = description.toLowerCase().split(/\s+/).slice(0, 3);
      const restates = name.split('.').every((part) => words.some((word) => word.includes(part)));
      expect(restates, `${name}: ${description}`).toBe(false);
    }
  });

  it('accepts knowledge topics on upsert, list and search and rejects unknown ones', () => {
    for (const topic of ['general', 'complaint', 'legal']) {
      expect(KnowledgeTopic.safeParse(topic).success).toBe(true);
      expect(knowledgeUpsert.input.safeParse({
        title: 'Nota', body: 'Cuerpo', topic,
      }).success).toBe(true);
      expect(knowledgeList.input.safeParse({ topic }).success).toBe(true);
      expect(knowledgeSearch.input.safeParse({ text: 'nota', topic }).success).toBe(true);
    }
    expect(knowledgeUpsert.input.safeParse({ title: 'Nota', body: 'Cuerpo' }).success).toBe(true);
    expect(KnowledgeTopic.safeParse('other').success).toBe(false);
    expect(knowledgeUpsert.input.safeParse({
      title: 'Nota', body: 'Cuerpo', topic: 'other',
    }).success).toBe(false);
    expect(knowledgeList.input.safeParse({ topic: 'other' }).success).toBe(false);
    expect(knowledgeSearch.input.safeParse({ text: 'nota', topic: 'other' }).success).toBe(false);
  });

  it('returns a topic on every knowledge note from list and search', () => {
    const note = {
      note_id: '018f0000-0000-7000-8000-00000000000a',
      title: 'Nota',
      body: 'Cuerpo',
      topic: 'legal',
    };
    expect(knowledgeList.output.safeParse({
      notes: [{ ...note, updated_at: '2026-06-01T12:00:00.000Z' }],
      next_cursor: null,
    }).success).toBe(true);
    expect(knowledgeSearch.output.safeParse({ notes: [note] }).success).toBe(true);
    expect(knowledgeList.output.safeParse({
      notes: [{ ...note, topic: 'other', updated_at: '2026-06-01T12:00:00.000Z' }],
      next_cursor: null,
    }).success).toBe(false);
    expect(knowledgeSearch.output.safeParse({
      notes: [{ ...note, topic: 'other' }],
    }).success).toBe(false);
  });

  it('exposes conversation tags on tag, untag, lead.get and lead.handed_off', () => {
    const leadId = '018f0000-0000-7000-8000-00000000000a';
    for (const tag of ['complaint', 'legal']) {
      expect(commands['conversation.tag'].input.safeParse({ lead_id: leadId, tag }).success).toBe(true);
      expect(commands['conversation.untag'].input.safeParse({ lead_id: leadId, tag }).success).toBe(true);
    }
    expect(commands['conversation.tag'].input.safeParse({ lead_id: leadId, tag: 'other' }).success).toBe(false);
    expect(commands['conversation.untag'].input.safeParse({ lead_id: leadId, tag: 'other' }).success).toBe(false);
    expect(leadGet.output.shape.tags.safeParse(['complaint', 'legal']).success).toBe(true);
    expect(leadGet.output.shape.tags.safeParse(['other']).success).toBe(false);
    expect(events['temari.lead.handed_off.v1'].data.safeParse({
      lead_id: leadId,
      ref_source: null,
      ref_id: null,
      reason: 'pide una persona',
      tags: ['legal'],
    }).success).toBe(true);
  });

  it('rejects an unsupported country on account.create', () => {
    expect(
      accountCreate.input.safeParse({
        email: 'test@example.com',
        name: 'Test',
        country: 'US',
        timezone: 'America/Mexico_City',
      }).success,
    ).toBe(false);
  });

  it('rejects every removed vendor connection source', () => {
    for (const source of ['meta_lead_ads', 'google_ads', 'twilio', 'gmail', 'outlook',
      'easybroker', 'simulated']) {
      expect(ConnectionSource.safeParse(source).success).toBe(false);
    }
    expect(ConnectionSource.parse('api')).toBe('api');
  });

  it('accepts only the two local connection sources on connection.create', () => {
    for (const source of ['api', 'csv']) {
      expect(connectionCreate.input.safeParse({ source, name: 'Test' }).success).toBe(true);
    }
    expect(connectionCreate.input.safeParse({ source: 'twilio', name: 'Test' }).success)
      .toBe(false);
  });

  it('accepts only lower-case playbook slugs up to 40 characters', () => {
    expect(PlaybookName.safeParse('default').success).toBe(true);
    expect(PlaybookName.safeParse('property_visit_2').success).toBe(true);
    expect(PlaybookName.safeParse('a'.repeat(40)).success).toBe(true);
    expect(PlaybookName.safeParse('Webchat').success).toBe(false);
    expect(PlaybookName.safeParse('a'.repeat(41)).success).toBe(false);
    expect(PlaybookName.safeParse('property-visit').success).toBe(false);
    expect(PlaybookName.safeParse('').success).toBe(false);
  });

  it('accepts an optional playbook slug on lead.ingest and exposes playbook on lead.get', () => {
    const base = { contacts: [{ kind: 'phone', value: '570310133' }], source: 'api' };
    expect(leadIngest.input.safeParse(base).success).toBe(true);
    expect(leadIngest.input.safeParse({ ...base, playbook: 'property_visit' }).success).toBe(true);
    expect(leadIngest.input.safeParse({ ...base, playbook: 'default' }).success).toBe(true);
    expect(leadIngest.input.safeParse({ ...base, playbook: 'Webchat' }).success).toBe(false);
    expect(leadIngest.input.safeParse({ ...base, playbook: 'property-visit' }).success).toBe(false);
    expect(leadIngest.input.safeParse({ ...base, playbook: '' }).success).toBe(false);
    expect(leadGet.output.shape.playbook.safeParse('default').success).toBe(true);
    expect(leadGet.output.shape.playbook.safeParse('property_visit').success).toBe(true);
    expect(leadGet.output.shape.playbook.safeParse(null).success).toBe(false);
  });

  it('accepts an optional property anchor on lead.ingest and exposes anchor_property_id on lead.get', () => {
    const base = { contacts: [{ kind: 'phone', value: '570310133' }], source: 'api' };
    expect(leadIngest.input.safeParse(base).success).toBe(true);
    expect(leadIngest.input.safeParse({ ...base, property: { property_id: propertyBase.property_id } }).success).toBe(true);
    expect(leadIngest.input.safeParse({ ...base, property: { ref_source: 'host-app', ref_id: 'listing-1' } }).success).toBe(true);
    expect(leadIngest.input.safeParse({ ...base, property: {} }).success).toBe(false);
    expect(leadIngest.input.safeParse({ ...base, property: { property_id: 'not-a-uuid' } }).success).toBe(false);
    expect(leadIngest.input.safeParse({ ...base, property: { ref_source: 'host-app' } }).success).toBe(false);
    expect(leadGet.output.shape.anchor_property_id.safeParse(propertyBase.property_id).success).toBe(true);
    expect(leadGet.output.shape.anchor_property_id.safeParse(null).success).toBe(true);
    expect(leadGet.output.shape.anchor_property_id.safeParse('not-a-uuid').success).toBe(false);
  });

  it('rejects lead.ingest with no contacts', () => {
    expect(leadIngest.input.safeParse({ contacts: [], source: 'api' }).success).toBe(false);
  });

  it('bounds and trims lead.ingest context to 1..4000 characters', () => {
    const base = { contacts: [{ kind: 'phone', value: '570310133' }], source: 'api' };
    const parsed = leadIngest.input.parse({ ...base, context: '  Depto Reforma, 3.2 MDP  ' });
    expect(parsed.context).toBe('Depto Reforma, 3.2 MDP');
    expect(leadIngest.input.safeParse({ ...base, context: 'x'.repeat(4000) }).success).toBe(true);
    for (const context of ['', '   ', 'x'.repeat(4001)]) {
      expect(leadIngest.input.safeParse({ ...base, context }).success).toBe(false);
    }
  });

  it('accepts an optional per-lead first-contact override', () => {
    const base = { contacts: [{ kind: 'phone', value: '570310133' }], source: 'api' };
    expect(leadIngest.input.safeParse(base).success).toBe(true);
    expect(leadIngest.input.safeParse({ ...base, first_contact: true }).success).toBe(true);
    expect(leadIngest.input.safeParse({ ...base, first_contact: false }).success).toBe(true);
    expect(leadIngest.input.safeParse({ ...base, first_contact: 'auto' }).success).toBe(false);
  });

  it('accepts lead.ingest with a labeled phone and email', () => {
    expect(
      leadIngest.input.safeParse({
        contacts: [
          { kind: 'phone', value: '570310133', label: 'primary' },
          {
            kind: 'email',
            value: 'MariadelosAngeles.AlcantardePedroza55@hotmail.com',
            label: 'work',
          },
        ],
        source: 'api',
      }).success,
    ).toBe(true);
  });


  it('registers queries with bounded limits', () => {
    expect(queries['lead.list'].input.parse({}).limit).toBe(50);
    expect(queries['lead.list'].input.safeParse({ limit: 101 }).success).toBe(false);
    expect(queries['lead.messages'].input.safeParse({ lead_id: 'nope' }).success).toBe(false);
  });

  it('trims and lowercases an email', () => {
    const result = Email.safeParse(' Foo@Bar.com ');
    expect(result.success).toBe(true);
    if (result.success) expect(result.data).toBe('foo@bar.com');
  });

  it('validates the source mode of a csv field mapping', () => {
    const field = (value: unknown) => csvFieldMapping.safeParse(value).success;
    const base = { target: 'name' };

    expect(field({ ...base, columns: ['Nombre'] })).toBe(true);
    expect(field({ ...base, columns: ['Nombre', 'Nombre 2'] })).toBe(false);
    expect(field({ ...base, columns: [] })).toBe(false);
    expect(field({ ...base, columns: ['A', 'B'], mode: 'chain' })).toBe(true);
    expect(field({ ...base, columns: ['A', 'B'], mode: 'concat' })).toBe(false);
    expect(field({ ...base, columns: ['A', 'B'], mode: 'concat', separator: ',' })).toBe(true);
    expect(field({ ...base, columns: ['A', 'B'], mode: 'concat', separator: '' })).toBe(true);
    expect(field({ ...base, columns: ['A', 'B'], mode: 'concat', separator: ', ' })).toBe(false);
    expect(field({ ...base, columns: ['A'], mode: 'concat', separator: ',' })).toBe(false);
  });

  it('allows a constant source only with an empty columns list and a value', () => {
    const field = (value: unknown) => csvFieldMapping.safeParse(value).success;
    const base = { target: 'ref_id' };

    expect(field({ ...base, columns: [], mode: 'constant', value: 'web' })).toBe(true);
    expect(field({ ...base, columns: ['Origen'], mode: 'constant', value: 'web' })).toBe(false);
    expect(field({ ...base, columns: [], mode: 'constant' })).toBe(false);
    expect(field({ ...base, columns: ['Origen'], value: 'web' })).toBe(false);
    expect(field({ ...base, columns: [], value: 'web' })).toBe(false);
  });

  it('offers one labeled entry per allowed separator', () => {
    expect(CSV_SEPARATOR_OPTIONS.map((option) => option.value)).toEqual([' ', ',', ';', '-', '|', '']);
    for (const option of CSV_SEPARATOR_OPTIONS) {
      expect(option.label.trim()).not.toBe('');
    }
    expect(CSV_SEPARATOR_OPTIONS[1]?.label).toBe('Coma (,)');
  });

  it('keeps the required target groups per kind', () => {
    expect(CSV_REQUIRED_GROUPS.filter((group) => group.target === 'lead'))
      .toEqual([{ target: 'lead', anyOf: ['contacts.phone', 'contacts.email'], message: 'Se necesita teléfono o correo' }]);
    expect(CSV_REQUIRED_GROUPS.filter((group) => group.target === 'property').map((group) => group.anyOf))
      .toEqual([['name'], ['kind']]);
  });

  it('takes default and empty_if as chain ops instead of field props', () => {
    const field = (value: unknown) => csvFieldMapping.safeParse(value).success;
    const base = { target: 'name', columns: ['Nombre'] };

    expect(field({ ...base, transforms: [{ op: 'default', value: 'Casa' }, { op: 'empty_if', values: ['N/A'] }] })).toBe(true);
    expect(field({ ...base, transforms: [{ op: 'default', value: '' }] })).toBe(false);
    expect(field({ ...base, transforms: [{ op: 'empty_if', values: [] }] })).toBe(false);
  });

  it('loads a csv file only by its own tested mapping', () => {
    const fileId = '018f0000-0000-7000-8000-00000000000a';
    const mapping = { fields: [{ target: 'name', columns: ['Nombre'] }] };

    expect(csvFileStart.input.safeParse({ file_id: fileId }).success).toBe(true);
    // The mapping comes from the file: a payload one is dropped, never used.
    expect(csvFileStart.input.parse({ file_id: fileId, mapping })).toEqual({ file_id: fileId });
    expect(csvFileTest.input.safeParse({ file_id: fileId, mapping }).data?.seed).toBe(0);
    expect(csvFileTest.input.safeParse({ file_id: fileId }).success).toBe(false);
  });

  it('accepts the three spreadsheet delimiters on csv_file.upload', () => {
    const upload = (delimiter?: unknown) => csvFileUpload.input.safeParse({
      name: 'export.csv', category: 'lead', csv: 'a\n1', delimiter,
    }).success;

    expect(upload(undefined)).toBe(true);
    expect(upload(';')).toBe(true);
    expect(upload('\t')).toBe(true);
    expect(upload('|')).toBe(false);
  });

  it('suggests a mapping from header synonyms, ignoring case and accents', () => {
    expect(suggestCsvMapping('lead', ['TELÉFONO', 'Nombre', 'Recámaras'])).toEqual({
      fields: [
        { target: 'name', columns: ['Nombre'], mode: 'single' },
        { target: 'contacts.phone', columns: ['TELÉFONO'], mode: 'single' },
      ],
    });
    // One header feeds one target only, and nothing matching leaves no suggestion.
    expect(suggestCsvMapping('lead', ['Recámaras'])).toBeNull();
  });

  it('suggests the new property targets from their Spanish headers', () => {
    expect(suggestCsvMapping('property', [
      'Nombre', 'Tipo de propiedad', 'Uso', 'Dirección', 'M² construidos', 'Recámaras', 'Año de construcción',
    ])).toEqual({
      fields: [
        { target: 'kind', columns: ['Tipo de propiedad'], mode: 'single' },
        { target: 'use', columns: ['Uso'], mode: 'single' },
        { target: 'name', columns: ['Nombre'], mode: 'single' },
        { target: 'location.address', columns: ['Dirección'], mode: 'single' },
        { target: 'specs.bedrooms', columns: ['Recámaras'], mode: 'single' },
        { target: 'specs.built_area', columns: ['M² construidos'], mode: 'single' },
        { target: 'specs.year_built', columns: ['Año de construcción'], mode: 'single' },
      ],
    });
  });

  it('refuses a subtype from another kind on lead.qualify, accepting it alone', () => {
    const leadId = { lead_id: '018f0000-0000-7000-8000-00000000000a' };
    expect(leadQualify.input.safeParse({ ...leadId, subtype: 'villa', kind: 'unit' }).success).toBe(false);
    expect(leadQualify.input.safeParse({ ...leadId, subtype: 'villa' }).success).toBe(true);
  });

  it('refuses price_min > price_max and limit 11 on property.search', () => {
    expect(propertySearch.input.safeParse({ price_min: 10, price_max: 5 }).success).toBe(false);
    expect(propertySearch.input.safeParse({ price_min: 5, price_max: 10 }).success).toBe(true);
    expect(propertySearch.input.safeParse({ limit: 11 }).success).toBe(false);
    expect(propertySearch.input.parse({}).limit).toBe(5);
  });

  it('refuses a subtype from another kind on property.upsert', () => {
    expect(propertyUpsert.input.safeParse({ ...propertyBase, subtype: 'villa' }).success).toBe(false);
    expect(propertyUpsert.input.safeParse({ ...propertyBase, subtype: 'apartment' }).success).toBe(true);
  });

  it('requires property.upsert ref_source and ref_id together and defaults observed_scope to detail', () => {
    const base = { kind: 'unit', name: 'Depto' };
    expect(propertyUpsert.input.safeParse(base).success).toBe(true);
    expect(propertyUpsert.input.parse(base).observed_scope).toBe('detail');
    expect(propertyUpsert.input.safeParse({ ...base, ref_source: 'csv' }).success).toBe(false);
    expect(propertyUpsert.input.safeParse({ ...base, ref_id: 'one' }).success).toBe(false);
    expect(propertyUpsert.input.safeParse({
      ...base, ref_source: 'csv', ref_id: 'one', observed_scope: 'lifecycle',
    }).success).toBe(true);
  });

  it('refuses duplicate spec scope:key on property.upsert', () => {
    const spec = { key: 'bedrooms', scope: 'unit', value: 2 };
    expect(propertyUpsert.input.safeParse({ ...propertyBase, specs: [spec, spec] }).success).toBe(false);
    expect(propertyUpsert.input.safeParse({
      ...propertyBase,
      specs: [spec, { key: 'bathrooms', scope: 'unit', value: 1 }],
    }).success).toBe(true);
  });

  it('refuses an unknown vocabulary key on vocabulary.set', () => {
    expect(vocabularySet.input.safeParse({ locale: 'es-MX', key: 'spec.not_a_spec', label: 'X' }).success).toBe(false);
    expect(vocabularySet.input.safeParse({ locale: 'es-MX', key: 'spec.pool', label: 'Alberca' }).success).toBe(true);
  });

  it('accepts only the two lead ref policies on account.lead_ref_policy_set', () => {
    expect(accountLeadRefPolicySet.input.safeParse({ policy: 'first' }).success).toBe(true);
    expect(accountLeadRefPolicySet.input.safeParse({ policy: 'latest' }).success).toBe(true);
    for (const policy of ['append', 'never', '']) {
      expect(accountLeadRefPolicySet.input.safeParse({ policy }).success).toBe(false);
    }
  });

  it('requires lead.ingest ref_source and ref_id together and keeps on_duplicate optional', () => {
    const base = { contacts: [{ kind: 'phone', value: '570310133' }], source: 'api' };
    expect(leadIngest.input.parse(base).on_duplicate).toBeUndefined();
    expect(leadIngest.input.safeParse({ ...base, ref_source: 'host-app' }).success).toBe(false);
    expect(leadIngest.input.safeParse({ ...base, ref_id: 'one' }).success).toBe(false);
    expect(leadIngest.input.safeParse({ ...base, ref_source: 'host-app', ref_id: 'one' })
      .success).toBe(true);
    expect(leadIngest.input.safeParse({ ...base, on_duplicate: 'merge' }).success).toBe(false);
  });

  it('accepts price_on_request without a price, refuses it with one, and refuses no price without the flag', () => {
    const operation = (extra: Record<string, unknown>) => propertyUpsert.input.safeParse({
      ...propertyBase,
      financials: { operations: [{ type: 'sale', currency: 'MXN', ...extra }] },
    }).success;
    expect(operation({ price_on_request: true })).toBe(true);
    expect(operation({ price_on_request: true, price: 100 })).toBe(false);
    expect(operation({})).toBe(false);
  });

  it('requires project.upsert ref_source and ref_id together', () => {
    expect(projectUpsert.input.safeParse({ name: 'Torres', ref_source: 'host' }).success)
      .toBe(false);
    expect(projectUpsert.input.safeParse({ name: 'Torres', ref_id: 'one' }).success)
      .toBe(false);
    expect(projectUpsert.input.safeParse({
      name: 'Torres', ref_source: 'host', ref_id: 'one', metadata: { a: 1 },
    }).success).toBe(true);
  });

  it('requires account.create ref_source and ref_id together', () => {
    const base = { email: 'test@example.com', name: 'Test', country: 'MX', timezone: 'America/Mexico_City' };
    expect(accountCreate.input.safeParse({ ...base, ref_source: 'host' }).success).toBe(false);
    expect(accountCreate.input.safeParse({
      ...base,
      ref_source: 'host', ref_id: 'one', metadata: { a: 1 },
    }).success).toBe(true);
  });

  it('refuses a blank project name on project.upsert', () => {
    expect(projectUpsert.input.safeParse({ name: '   ' }).success).toBe(false);
    expect(projectUpsert.input.safeParse({ name: 'Torres del Sol' }).success).toBe(true);
  });

  it('accepts nested JSON metadata and rejects more than 16 KB', () => {
    const nested = { host: { tags: ['a', 1, true, null], nested: { ok: true } } };
    expect(Metadata.safeParse(nested).success).toBe(true);
    expect(MetadataPatch.safeParse({ ...nested, remove: null }).success).toBe(true);
    expect(Metadata.safeParse({ big: 'x'.repeat(20000) }).success).toBe(false);
    expect(MetadataPatch.safeParse({ big: 'x'.repeat(20000) }).success).toBe(false);
  });

  it('rejects metadata that cannot round-trip through JSON', () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    for (const bad of [{ n: 1n }, circular]) {
      expect(Metadata.safeParse(bad).success).toBe(false);
      expect(MetadataPatch.safeParse(bad).success).toBe(false);
    }
  });

  it('requires message.receive and message.delivery ref_source and ref_id together', () => {
    const leadId = '018f0000-0000-7000-8000-00000000000a';
    const base = { lead_id: leadId, body: 'Hola' };
    expect(messageReceive.input.safeParse({ ...base, ref_source: 'host' }).success).toBe(false);
    expect(messageReceive.input.safeParse({ ...base, ref_id: 'one' }).success).toBe(false);
    expect(messageReceive.input.safeParse({
      ...base, ref_source: 'host', ref_id: 'one', metadata: { a: 1 },
    }).success).toBe(true);

    const deliveryBase = { message_id: leadId, status: 'sent' as const };
    expect(messageDelivery.input.safeParse({ ...deliveryBase, ref_source: 'whatsapp' }).success)
      .toBe(false);
    expect(messageDelivery.input.safeParse({ ...deliveryBase, ref_id: 'one' }).success)
      .toBe(false);
    expect(messageDelivery.input.safeParse({
      ...deliveryBase, ref_source: 'whatsapp', ref_id: 'one',
    }).success).toBe(true);
  });

  it('accepts a receive with only an image attachment and no body', () => {
    const parsed = messageReceive.input.safeParse({
      lead_id: '018f0000-0000-7000-8000-00000000000a',
      attachments: [{
        kind: 'image',
        url: 'https://cdn.example.com/fachada.jpg',
        caption: 'Fachada del departamento',
      }],
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.body).toBeUndefined();
  });

  it('requires a body or at least one attachment on receive, reply and log', () => {
    const leadId = '018f0000-0000-7000-8000-00000000000a';
    const inputs = [
      messageReceive.input.safeParse({ lead_id: leadId }),
      messageReply.input.safeParse({ lead_id: leadId }),
      messageLog.input.safeParse({
        lead_id: leadId,
        direction: 'outbound',
        channel: 'email',
        occurred_at: '2026-06-15T15:30:00.000-06:00',
      }),
    ];
    for (const result of inputs) {
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues.some((issue) => issue.path[0] === 'body')).toBe(true);
      }
    }
  });

  it('rejects a non-https attachment url', () => {
    expect(messageReceive.input.safeParse({
      lead_id: '018f0000-0000-7000-8000-00000000000a',
      attachments: [{ kind: 'image', url: 'http://cdn.example.com/fachada.jpg' }],
    }).success).toBe(false);
  });

  it('trims attachment text and rejects blank or over-long text fields', () => {
    const parsed = MessageAttachment.parse({
      kind: 'audio',
      url: 'https://cdn.example.com/nota.ogg',
      name: '  nota.ogg  ',
      transcript: '  Busco depa en Roma  ',
    });
    expect(parsed.name).toBe('nota.ogg');
    expect(parsed.transcript).toBe('Busco depa en Roma');
    expect(MessageAttachment.safeParse({
      kind: 'image',
      url: 'https://cdn.example.com/fachada.jpg',
      caption: '   ',
    }).success).toBe(false);
    expect(MessageAttachment.safeParse({
      kind: 'file',
      url: 'https://cdn.example.com/ficha.pdf',
      name: 'x'.repeat(201),
    }).success).toBe(false);
  });

  it('accepts voice as a message.receive channel', () => {
    expect(messageReceive.input.safeParse({
      lead_id: '018f0000-0000-7000-8000-00000000000a',
      body: 'Hola',
      channel: 'voice',
    }).success).toBe(true);
  });

  it('rejects a sending status on message.delivery', () => {
    expect(messageDelivery.input.safeParse({
      message_id: '018f0000-0000-7000-8000-00000000000a',
      status: 'sending',
    }).success).toBe(false);
  });

  it('trims ref fields and rejects empty, whitespace-only or over-long values', () => {
    expect(RefSource.parse('  host-a  ')).toBe('host-a');
    for (const value of ['', '   ', 'x'.repeat(61)]) {
      expect(RefSource.safeParse(value).success).toBe(false);
    }
    expect(RefId.parse('  ext-1  ')).toBe('ext-1');
    for (const value of ['', '   ', 'x'.repeat(201)]) {
      expect(RefId.safeParse(value).success).toBe(false);
    }
  });
});
