import { createResendMailer } from '@temari/adapters';

export type Mail = {
  to: string;
  subject: string;
  text: string;
  /** Outbox event id: lets an idempotent provider skip a retry's duplicate send. */
  idempotencyKey?: string;
};

export type Mailer = {
  send(mail: Mail): Promise<void>;
};

export type MailerConfig = {
  /** `resend` for staging/production, `console` for local development. */
  provider: 'resend' | 'console';
  from?: string;
  resendApiKey?: string;
  fetchImpl?: typeof fetch;
  log?: (line: string) => void;
};

/** Dev mailer: prints the whole message, including the OTP, to the worker log. */
function createConsoleMailer(log: (line: string) => void): Mailer {
  return {
    async send({ to, subject, text }) {
      log(`MAIL> ${JSON.stringify({ to, subject, text })}`);
    },
  };
}

export function createMailer({
  provider, from, resendApiKey, fetchImpl, log = console.log,
}: MailerConfig): Mailer {
  if (provider === 'console') return createConsoleMailer(log);
  if (provider !== 'resend') throw new Error(`EMAIL_PROVIDER is invalid: ${provider}`);
  if (!resendApiKey) throw new Error('RESEND_API_KEY is required');
  if (!from) throw new Error('MAIL_FROM is required');
  return createResendMailer({ apiKey: resendApiKey, from, fetchImpl });
}
