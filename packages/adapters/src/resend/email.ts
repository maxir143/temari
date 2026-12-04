/** Neutral mail shape shared by the worker; vendor details stay here. */
export type ResendMail = {
  to: string;
  subject: string;
  text: string;
  /** Outbox event id: retries reuse the key so Resend sends the OTP once. */
  idempotencyKey?: string;
};

export type ResendMailer = {
  send(mail: ResendMail): Promise<void>;
};

export type ResendConfig = {
  apiKey: string;
  from: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
};

const RESEND_API = 'https://api.resend.com';

export function createResendMailer({
  apiKey,
  from,
  baseUrl = RESEND_API,
  fetchImpl = fetch,
}: ResendConfig): ResendMailer {
  if (!apiKey) throw new Error('resend api key is required');
  if (!from) throw new Error('resend from address is required');

  return {
    async send({ to, subject, text, idempotencyKey }) {
      let response: Response;
      try {
        response = await fetchImpl(`${baseUrl.replace(/\/$/, '')}/emails`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
          },
          body: JSON.stringify({ from, to, subject, text }),
        });
      } catch {
        // Network failures are retried by the outbox; no provider text to expose.
        throw new Error('resend request failed');
      }
      if (!response.ok) {
        // Only the status and error name: provider text can echo addresses or codes.
        const body = await response.text().catch(() => '');
        let name = '';
        try {
          const parsed = JSON.parse(body) as { name?: unknown };
          if (typeof parsed.name === 'string') name = parsed.name;
        } catch {
          // A non-JSON error still gets a useful status-only message.
        }
        throw new Error(`resend ${response.status}${name ? ` ${name}` : ''}`);
      }
    },
  };
}
