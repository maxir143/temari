import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { googleAdsMapper } from './mapper.ts';
import { parseGoogleAdsWebhook } from './webhook.ts';

type Raw = {
  lead_id: string;
  google_key: string;
  user_column_data: unknown[];
  [key: string]: unknown;
};

function fixture(name: string): Raw {
  return JSON.parse(
    readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'),
  ) as Raw;
}

describe('google ads webhook', () => {
  it('requires lead_id and user_column_data', () => {
    expect(() => parseGoogleAdsWebhook({})).toThrow();
    expect(() => parseGoogleAdsWebhook({ lead_id: 'x' })).toThrow();
  });

  it('strips google_key from the payload but returns it for verification', () => {
    const raw = fixture('lead.json');
    const parsed = parseGoogleAdsWebhook(raw);

    expect(parsed.leadId).toBe(raw.lead_id);
    expect(parsed.googleKey).toBe(raw.google_key);
    expect(parsed.payload).not.toHaveProperty('google_key');
    expect(JSON.stringify(parsed.payload)).not.toContain(raw.google_key);
  });
});

describe('googleAdsMapper', () => {
  it('maps the full lead fixture', () => {
    const raw = fixture('lead.json');

    expect(googleAdsMapper(parseGoogleAdsWebhook(raw).payload)).toMatchObject({
      name: 'Ana López',
      contacts: [
        { kind: 'phone', value: '+52 55 1234 5678' },
        { kind: 'email', value: 'ana@example.com' },
      ],
      source: 'google_ads',
      source_ref: raw.lead_id,
      attributes: {
        Presupuesto: '3M',
        form_id: 40000000000,
        campaign_id: 12345678901,
        adgroup_id: 20000000000,
        gcl_id: 'gclid-test',
        is_test: true,
      },
    });
  });

  it('never maps the secret when given a raw fixture', () => {
    const raw = fixture('lead.json');
    const mapped = googleAdsMapper(raw);

    expect(mapped.attributes).not.toHaveProperty('google_key');
    expect(JSON.stringify(mapped)).not.toContain(raw.google_key);
  });

  it('joins FIRST_NAME and LAST_NAME when there is no FULL_NAME', () => {
    const raw = fixture('lead-split-name.json');
    const mapped = googleAdsMapper(raw);

    expect(mapped.name).toBe('Victor Manuel Contreras Adorno');
    expect(mapped.contacts).toEqual([{ kind: 'phone', value: '+52 545455776' }]);
  });

  it('labels work contacts and keeps their columns out of attributes', () => {
    const raw = fixture('lead.json');
    const mapped = googleAdsMapper({
      ...raw,
      user_column_data: [
        ...raw.user_column_data,
        { column_name: 'Work Phone', string_value: '+52 55 9999 0000', column_id: 'WORK_PHONE' },
        { column_name: 'Work Email', string_value: 'ana@work.example.com', column_id: 'WORK_EMAIL' },
      ],
    });

    expect(mapped.contacts).toContainEqual({
      kind: 'phone', value: '+52 55 9999 0000', label: 'work',
    });
    expect(mapped.contacts).toContainEqual({
      kind: 'email', value: 'ana@work.example.com', label: 'work',
    });
    expect(mapped.attributes).not.toHaveProperty('Work Phone');
    expect(mapped.attributes).not.toHaveProperty('Work Email');
  });

  it('throws when the payload has no phone or email', () => {
    expect(() => googleAdsMapper(fixture('lead-no-contact.json')))
      .toThrow('no phone or email');
  });
});
