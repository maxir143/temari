import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { sendTwilioMessage, TwilioRetryableError } from './send.ts';
import { verifyTwilioSignature } from './signature.ts';
import { loadTemplates, localeForCountry, resolveTemplate } from './templates.ts';
import { mapTwilioStatus, parseTwilioInbound, parseTwilioStatus } from './webhook.ts';

const inbound = JSON.parse(
  readFileSync(new URL('./fixtures/inbound.json', import.meta.url), 'utf8'),
) as Record<string, string>;
const status = JSON.parse(
  readFileSync(new URL('./fixtures/status.json', import.meta.url), 'utf8'),
) as Record<string, string>;

const accountSid = 'AC00000000000000000000000000000000';
const authToken = 'twilio-auth-token-secret';
const sid = 'SM0123456789abcdef0123456789abcdef';

function jsonResponse(body: unknown, statusCode = 200): Response {
  return new Response(JSON.stringify(body), { status: statusCode });
}

describe('Twilio signature', () => {
  // Twilio's documented example: token 12345, this URL and these five parameters.
  const url = 'https://mycompany.com/myapp.php?foo=1&bar=2';
  const params = {
    CallSid: 'CA1234567890ABCDE',
    Caller: '+14158675309',
    Digits: '1234',
    From: '+14158675309',
    To: '+18005551212',
  };
  const signature = 'RSOYDt4T1cUTdK1PDd93/VVr8B8=';

  it('matches the documented HMAC-SHA1 example', () => {
    expect(verifyTwilioSignature({ authToken: '12345', url, params, signature })).toBe(true);
  });

  it('does not depend on parameter order', () => {
    const reordered = new URLSearchParams([
      ['To', params.To],
      ['From', params.From],
      ['Digits', params.Digits],
      ['Caller', params.Caller],
      ['CallSid', params.CallSid],
    ]);
    expect(verifyTwilioSignature({ authToken: '12345', url, params: reordered, signature }))
      .toBe(true);
  });

  it('rejects a wrong token, an extra parameter and a missing signature', () => {
    expect(verifyTwilioSignature({ authToken: 'wrong', url, params, signature })).toBe(false);
    expect(verifyTwilioSignature({
      authToken: '12345',
      url,
      params: { ...params, Extra: 'x' },
      signature,
    })).toBe(false);
    expect(verifyTwilioSignature({ authToken: '12345', url, params, signature: undefined }))
      .toBe(false);
    expect(verifyTwilioSignature({ authToken: '', url, params, signature })).toBe(false);
  });
});

describe('Twilio webhooks', () => {
  it('parses a WhatsApp inbound and strips the address prefix', () => {
    const parsed = parseTwilioInbound(new URLSearchParams(inbound));
    expect(parsed).toMatchObject({
      messageSid: inbound.MessageSid,
      accountSid: accountSid,
      channel: 'whatsapp',
      from: '+529287659907',
      body: 'Hola, sigo interesado',
    });
  });

  it('parses SMS, marks media and maps callback statuses', () => {
    const sms = new URLSearchParams(inbound);
    sms.set('From', '+529287659907');
    sms.set('NumMedia', '1');
    expect(parseTwilioInbound(sms)).toMatchObject({ channel: 'sms', body: 'Hola, sigo interesado\n[media]' });
    expect(parseTwilioInbound(new URLSearchParams({ ...inbound, From: 'whatsapp:' }))).toBeNull();

    expect(mapTwilioStatus('sending')).toBe('sent');
    expect(mapTwilioStatus('undelivered')).toBe('failed');
    expect(mapTwilioStatus('read')).toBe('read');
    expect(parseTwilioStatus(new URLSearchParams(status))).toEqual({
      messageSid: status.MessageSid,
      accountSid,
      status: 'delivered',
    });
    const failed = new URLSearchParams(status);
    failed.set('MessageStatus', 'failed');
    failed.set('ErrorCode', '30007');
    expect(parseTwilioStatus(failed)?.error).toBe('twilio failed 30007');
  });
});

describe('Twilio templates', () => {
  it('loads the env JSON and rejects unknown keys and locales', () => {
    const templates = loadTemplates(JSON.stringify({
      welcome: { 'es-MX': { contentSid: 'HX123' } },
      followup: { 'es-ES': { contentSid: 'HX456' } },
    }));
    expect(resolveTemplate('welcome', 'es-MX', templates)).toEqual({ contentSid: 'HX123' });
    expect(resolveTemplate('followup', 'es-ES', templates)).toEqual({ contentSid: 'HX456' });
    expect(localeForCountry('MX')).toBe('es-MX');
    expect(localeForCountry('ES')).toBe('es-ES');
    expect(() => resolveTemplate('unknown', 'es-MX', templates)).toThrow('twilio template unavailable');
    expect(() => resolveTemplate('welcome', 'es-ES', templates)).toThrow('twilio template unavailable');
    expect(loadTemplates('')).toEqual({});
    expect(loadTemplates('{"welcome":{}}')).toEqual({ welcome: {} });
    expect(() => loadTemplates('not-json')).toThrow('invalid TWILIO_TEMPLATES');
  });
});

describe('Twilio send', () => {
  const input = {
    accountSid,
    authToken,
    from: 'whatsapp:+528101925847',
    to: 'whatsapp:+529287659907',
    statusCallback: 'https://temari.local/v1/inbound/twilio/connection/status',
    body: 'Hola',
  };

  it('posts a form with basic auth and returns the message sid', async () => {
    const mock = vi.fn(async (_url: string, _init: RequestInit) => jsonResponse({ sid }));
    const result = await sendTwilioMessage(input, mock as unknown as typeof fetch);

    expect(result).toEqual({ sid });
    const [url, init] = mock.mock.calls[0]!;
    expect(String(url)).toBe(
      `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`,
    );
    expect(init?.headers).toMatchObject({
      Authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    });
    const form = new URLSearchParams(String(init?.body));
    expect(Object.fromEntries(form)).toEqual({
      From: input.from, To: input.to, StatusCallback: input.statusCallback, Body: 'Hola',
    });
  });

  it('sends ContentSid and ContentVariables for a template', async () => {
    const mock = vi.fn(async (_url: string, _init: RequestInit) => jsonResponse({ sid }));
    await sendTwilioMessage({
      ...input,
      body: '',
      contentSid: 'HX123',
      contentVariables: '{"1":"Ana"}',
    }, mock as unknown as typeof fetch);
    const form = new URLSearchParams(String(mock.mock.calls[0]![1]?.body));
    expect(form.get('ContentSid')).toBe('HX123');
    expect(form.get('ContentVariables')).toBe('{"1":"Ana"}');
    expect(form.has('Body')).toBe(false);
  });

  it('retries 5xx, 429 and network failures but marks only 429/503 definite', async () => {
    for (const [fetchImpl, definite] of [
      [async () => jsonResponse({}, 500), false],
      [async () => jsonResponse({}, 503), true],
      [async () => jsonResponse({}, 429), true],
      [async () => { throw new Error(`socket broke for ${authToken}`); }, false],
    ] as const) {
      const error = await sendTwilioMessage(input, fetchImpl as unknown as typeof fetch)
        .catch((cause: unknown) => cause);
      expect(error).toBeInstanceOf(TwilioRetryableError);
      expect((error as TwilioRetryableError).definiteNonAcceptance).toBe(definite);
    }

    const bad = (async () => jsonResponse({
      code: 30007,
      message: `bad token ${authToken} to ${input.to}`,
    }, 400)) as unknown as typeof fetch;
    const error = await sendTwilioMessage(input, bad).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(TwilioRetryableError);
    const message = error instanceof Error ? error.message : String(error);
    expect(message).toBe('twilio 400 30007');
    expect(message).not.toContain(authToken);
    expect(message).not.toContain(input.to);
  });

  it('treats a body-read failure after a 2xx as ambiguous, a malformed 2xx body as invalid', async () => {
    const brokenBody = new Response(
      new ReadableStream({ pull: (c) => c.error(new Error('aborted')) }), { status: 201 },
    );
    const error = await sendTwilioMessage(input, (async () => brokenBody) as unknown as typeof fetch)
      .catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(TwilioRetryableError);
    expect((error as TwilioRetryableError).definiteNonAcceptance).toBe(false);

    const malformed = (async () => new Response('not json', { status: 201 })) as unknown as typeof fetch;
    const invalid = await sendTwilioMessage(input, malformed).catch((cause: unknown) => cause);
    expect(invalid).not.toBeInstanceOf(TwilioRetryableError);
    expect((invalid as Error).message).toBe('invalid twilio response');
  });
});
