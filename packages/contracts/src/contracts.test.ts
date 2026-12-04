import { describe, expect, it } from 'vitest';
import { events, isInternalEvent, queries } from './catalog.ts';
import { authOtpVerify } from './commands/auth.ts';
import {
  connectionCreate,
  connectionLeaseMailbox,
  connectionLinkEmail,
} from './commands/connection.ts';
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

  it('accepts outlook as a connection source and leases both mailbox sources by default', () => {
    expect(ConnectionSource.parse('outlook')).toBe('outlook');
    const input = { owner: 'worker-1' };
    expect(connectionLeaseMailbox.input.parse(input).sources).toEqual(['gmail', 'outlook']);
    expect(connectionLeaseMailbox.input.parse({ ...input, sources: ['outlook'] }).sources)
      .toEqual(['outlook']);
    expect(connectionLeaseMailbox.input.safeParse({ ...input, sources: ['csv'] }).success)
      .toBe(false);
    expect(connectionLinkEmail.input.parse({
      source: 'outlook', email: 'Broker@Example.com', credentials: 'cipher',
      cursor: 'https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$skiptoken=x',
    })).toMatchObject({ source: 'outlook', email: 'broker@example.com' });
  });

  it('only accepts secret-backed sources on connection.create', () => {
    for (const source of ['google_ads', 'api']) {
      expect(connectionCreate.input.safeParse({ source, name: 'Test' }).success).toBe(true);
    }
    expect(connectionCreate.input.safeParse({ source: 'csv', name: 'Test' }).success).toBe(false);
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
    for (const name of ['account.me', 'lead.list', 'lead.get', 'lead.messages']) {
      expect(Object.keys(queries)).toContain(name);
    }
    expect(queries['lead.list'].input.parse({}).limit).toBe(50);
    expect(queries['lead.list'].input.safeParse({ limit: 101 }).success).toBe(false);
    expect(queries['lead.messages'].input.safeParse({ lead_id: 'nope' }).success).toBe(false);
  });

  it('flags internal events', () => {
    expect(isInternalEvent('temari.auth.otp_requested.v1')).toBe(true);
    expect(isInternalEvent('temari.lead.ingested.v1')).toBe(false);
  });

  it('trims and lowercases an email', () => {
    const result = Email.safeParse(' Foo@Bar.com ');
    expect(result.success).toBe(true);
    if (result.success) expect(result.data).toBe('foo@bar.com');
  });
});
