import { z } from 'zod';

export class TwilioRetryableError extends Error {
  /** True only for 429/503: other retries may hide a message Twilio accepted. */
  constructor(message: string = 'twilio retryable', readonly definiteNonAcceptance = false) {
    super(message);
    this.name = 'TwilioRetryableError';
  }
}

const TWILIO_API = 'https://api.twilio.com/2010-04-01/Accounts';

const messageResponse = z.object({
  sid: z.string().regex(/^(SM|MM)[0-9a-f]{32}$/),
}).passthrough();

export type TwilioSendInput = {
  accountSid: string;
  authToken: string;
  from: string;
  to: string;
  statusCallback: string;
  body?: string;
  contentSid?: string;
  contentVariables?: string;
};

/** Only the numeric provider code is kept: Twilio's error text may echo tokens or numbers. */
async function errorCode(response: Response): Promise<string> {
  try {
    const body = await response.json() as { code?: unknown };
    return typeof body?.code === 'number' && Number.isInteger(body.code) ? String(body.code) : '0';
  } catch {
    return '0';
  }
}

const SEND_TIMEOUT_MS = 60_000;

/** Send one message with basic auth and a form body. Network/5xx/429 failures are retryable; only 429/503 prove non-acceptance. */
export async function sendTwilioMessage(
  input: TwilioSendInput,
  fetchImpl: typeof fetch = fetch,
): Promise<{ sid: string }> {
  const form = new URLSearchParams({
    From: input.from,
    To: input.to,
    StatusCallback: input.statusCallback,
  });
  if (input.contentSid) {
    form.set('ContentSid', input.contentSid);
    form.set('ContentVariables', input.contentVariables ?? '{}');
  } else {
    form.set('Body', input.body ?? '');
  }

  const authorization = `Basic ${Buffer.from(`${input.accountSid}:${input.authToken}`).toString('base64')}`;
  const url = `${TWILIO_API}/${encodeURIComponent(input.accountSid)}/Messages.json`;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        Authorization: authorization,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
      // A timeout may fire after Twilio accepted the request: it surfaces as ambiguous, never definite.
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
  } catch {
    throw new TwilioRetryableError('twilio unavailable');
  }

  if (response.status === 429 || response.status >= 500) {
    throw new TwilioRetryableError(
      `twilio status ${response.status}`, response.status === 429 || response.status === 503,
    );
  }
  if (!response.ok) {
    throw new Error(`twilio ${response.status} ${await errorCode(response)}`);
  }

  let text: string;
  try {
    text = await response.text();
  } catch {
    // The body read can abort after Twilio accepted the send: ambiguous, never a definite failure.
    throw new TwilioRetryableError('twilio response unreadable');
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error('invalid twilio response');
  }
  const parsed = messageResponse.safeParse(body);
  if (!parsed.success) throw new Error('invalid twilio response');
  return { sid: parsed.data.sid };
}
