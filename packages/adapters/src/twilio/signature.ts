import { createHmac, timingSafeEqual } from 'node:crypto';

export type TwilioSignatureInput = {
  authToken: string;
  /** The public URL Twilio called, including the query string. */
  url: string;
  params: URLSearchParams | Record<string, string>;
  signature: string | undefined;
};

function entries(
  params: TwilioSignatureInput['params'],
): [string, string][] {
  return params instanceof URLSearchParams
    ? Array.from(params.entries())
    : Object.entries(params);
}

/** URL + every POST parameter name and value, in parameter-name sort order. */
export function twilioSignatureBase(
  url: string,
  params: TwilioSignatureInput['params'],
): string {
  const sorted = entries(params).sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0);
  return url + sorted.map(([name, value]) => `${name}${value}`).join('');
}

/** HMAC-SHA1 over the exact public URL and form parameters, compared in constant time. */
export function verifyTwilioSignature(input: TwilioSignatureInput): boolean {
  if (!input.authToken || !input.signature) return false;
  const expected = createHmac('sha1', input.authToken)
    .update(twilioSignatureBase(input.url, input.params), 'utf8')
    .digest();
  const actual = Buffer.from(input.signature, 'base64');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
