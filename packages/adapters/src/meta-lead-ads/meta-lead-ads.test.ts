import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { fetchMetaLead, GRAPH_VERSION, RetryableError } from './graph.ts';
import { metaLeadMapper } from './mapper.ts';
import { parseMetaWebhook, verifyMetaSignature } from './webhook.ts';

const APP_SECRET = 'meta-app-secret';
const PAGE_TOKEN = 'page-token-secret';

function fixture(name: string): string {
  return readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
}

function json(name: string): unknown {
  return JSON.parse(fixture(name));
}

function sign(body: string, secret: string = APP_SECRET): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

describe('Meta webhook', () => {
  it('accepts a valid raw-body signature and rejects wrong, missing and malformed headers', () => {
    const body = fixture('webhook.json');

    expect(verifyMetaSignature(body, sign(body), APP_SECRET)).toBe(true);
    expect(verifyMetaSignature(Buffer.from(body), sign(body), APP_SECRET)).toBe(true);
    expect(verifyMetaSignature(body, sign(body, 'wrong'), APP_SECRET)).toBe(false);
    expect(verifyMetaSignature(body, undefined, APP_SECRET)).toBe(false);
    expect(verifyMetaSignature(body, 'sha256=deadbeef', APP_SECRET)).toBe(false);
    expect(verifyMetaSignature(body, sign(body), '')).toBe(false);
  });

  it('parses only leadgen changes and keeps the raw value', () => {
    const changes = parseMetaWebhook({
      object: 'page',
      entry: [
        {
          id: 'entry-page',
          changes: [
            { field: 'feed', value: { id: 'post' } },
            {
              field: 'leadgen',
              value: { leadgen_id: '444', form_id: '555', created_time: 1733200000 },
            },
          ],
        },
      ],
    });

    expect(changes).toEqual([{
      pageId: 'entry-page',
      leadgenId: '444',
      value: { leadgen_id: '444', form_id: '555', created_time: 1733200000 },
    }]);
    expect(parseMetaWebhook(json('webhook.json'))[0]).toMatchObject({
      pageId: 'page-123',
      leadgenId: '444',
      value: { page_id: 'page-123', adgroup_id: '666', ad_id: '777' },
    });
  });
});

describe('fetchMetaLead', () => {
  it('fetches the lead with the page token and parses it', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(fixture('lead.json'), { status: 200 })) as unknown as typeof fetch;
    const lead = await fetchMetaLead('444', PAGE_TOKEN, fetchImpl);

    expect(fetchImpl).toHaveBeenCalledWith(expect.stringMatching(new RegExp(
      `^https://graph\\.facebook\\.com/${GRAPH_VERSION}/444\\?access_token=${encodeURIComponent(PAGE_TOKEN)}`
      + '&fields=id,created_time,field_data,form_id,ad_id,campaign_id,is_organic$',
    )));
    expect(lead.id).toBe('444');
  });

  it('retries 5xx, 429 and network failures', async () => {
    for (const fetchImpl of [
      async () => new Response('{}', { status: 500 }),
      async () => new Response('{}', { status: 429 }),
      async () => { throw new Error(`socket failed for ${PAGE_TOKEN}`); },
    ] as unknown as typeof fetch[]) {
      await expect(fetchMetaLead('444', PAGE_TOKEN, fetchImpl))
        .rejects.toBeInstanceOf(RetryableError);
    }
  });

  it('never echoes a Graph message or token on 4xx', async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({
      error: { message: `Invalid token: ${PAGE_TOKEN}`, code: 190, type: 'OAuthException' },
    }), { status: 400 })) as unknown as typeof fetch;

    await expect(fetchMetaLead('444', PAGE_TOKEN, fetchImpl))
      .rejects.toThrow('graph error 400 190/OAuthException');
    await expect(fetchMetaLead('444', PAGE_TOKEN, fetchImpl))
      .rejects.not.toThrow(PAGE_TOKEN);
  });

  it('blocks a 4xx even when Graph returns a non-JSON body', async () => {
    const fetchImpl = (async () => new Response('Bad Request', { status: 400 })) as unknown as typeof fetch;

    await expect(fetchMetaLead('444', PAGE_TOKEN, fetchImpl))
      .rejects.toThrow('graph error 400 -/-');
    await expect(fetchMetaLead('444', PAGE_TOKEN, fetchImpl))
      .rejects.not.toBeInstanceOf(RetryableError);
  });

  it('uses only a numeric code and a plain type from the Graph error body', async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({
      error: { message: PAGE_TOKEN, code: '190', type: { value: PAGE_TOKEN } },
    }), { status: 401 })) as unknown as typeof fetch;

    await expect(fetchMetaLead('444', PAGE_TOKEN, fetchImpl))
      .rejects.toThrow('graph error 401 -/-');
  });

  it('never leaks a raw or URL-encoded token in a Graph 4xx error', async () => {
    const token = 'page+token/with=chars';
    const encoded = encodeURIComponent(token);
    const fetchImpl = (async () => new Response(JSON.stringify({
      error: { message: `Invalid token: ${token} (${encoded})`, type: encoded },
    }), { status: 400 })) as unknown as typeof fetch;

    const error = await fetchMetaLead('444', token, fetchImpl).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(RetryableError);
    const message = error instanceof Error ? error.message : String(error);
    expect(message).toContain('graph error 400');
    expect(message).not.toContain(token);
    expect(message).not.toContain(encoded);
  });
});

describe('metaLeadMapper', () => {
  it('maps names, contacts and other fields from the Graph fixture', () => {
    const mapped = metaLeadMapper(metaGraphLeadFixture());

    expect(mapped.name).toBe('Ana López');
    expect(mapped.contacts).toEqual([
      { kind: 'email', value: 'ana@example.com' },
      { kind: 'phone', value: '+5215512345678' },
    ]);
    expect(mapped.source).toBe('meta_lead_ads');
    expect(mapped.source_ref).toBe('444');
    expect(JSON.stringify(mapped)).not.toContain(APP_SECRET);
    expect(JSON.stringify(mapped)).not.toContain(PAGE_TOKEN);
  });

  it('joins first and last name, labels work contacts and throws without contacts', () => {
    const lead = metaGraphLeadFixture();
    lead.field_data = [
      { name: 'first_name', values: ['Victor'] },
      { name: 'last_name', values: ['Manuel'] },
      { name: 'email', values: ['ana@work.example.com'] },
      { name: 'work_email', values: ['other@work.example.com'] },
      { name: 'work_phone_number', values: ['+525599990000'] },
    ];
    const mapped = metaLeadMapper(lead);

    expect(mapped.name).toBe('Victor Manuel');
    expect(mapped.contacts).toContainEqual({
      kind: 'email', value: 'other@work.example.com', label: 'work',
    });
    expect(mapped.contacts).toContainEqual({
      kind: 'phone', value: '+525599990000', label: 'work',
    });
    expect(mapped.attributes).not.toHaveProperty('work_email');
    expect(() => metaLeadMapper(json('lead-no-contact.json') as never))
      .toThrow('no phone or email');
  });
});

function metaGraphLeadFixture(): ReturnType<typeof json> & {
  id: string;
  field_data: { name: string; values: string[] }[];
} {
  return json('lead.json') as ReturnType<typeof json> & {
    id: string;
    field_data: { name: string; values: string[] }[];
  };
}
