import { describe, expect, it } from 'vitest';
import { events, queries } from './catalog.ts';
import { authOtpVerify } from './commands/auth.ts';
import { connectionCreate } from './commands/connection.ts';
import { csvFieldMapping } from './commands/csv.ts';
import { leadIngest } from './commands/lead.ts';
import { ConnectionSource, Email } from './common.ts';
import { EventEnvelope } from './envelope.ts';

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

  it('rejects an unsupported country on auth.otp_verify', () => {
    expect(
      authOtpVerify.input.safeParse({
        email: 'test@example.com',
        code: '123456',
        account: {
          name: 'Test',
          country: 'US',
          timezone: 'America/Mexico_City',
        },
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

  it('rejects lead.ingest with no contacts', () => {
    expect(leadIngest.input.safeParse({ contacts: [], source: 'api' }).success).toBe(false);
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

  it('rejects a 5-digit code on auth.otp_verify', () => {
    expect(
      authOtpVerify.input.safeParse({
        email: 'MariadelosAngeles.AlcantardePedroza55@hotmail.com',
        code: '12345',
      }).success,
    ).toBe(false);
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
    expect(field({ ...base, columns: ['A', 'B'], mode: 'concat', separator: ', ' })).toBe(true);
    expect(field({ ...base, columns: ['A'], mode: 'concat', separator: ', ' })).toBe(false);
  });
});
