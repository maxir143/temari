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
  log?: (line: string) => void;
};

/** Log-channel mailer: prints the whole message, including the OTP, to the worker log. */
export function createMailer({ log = console.log }: MailerConfig = {}): Mailer {
  return {
    async send({ to, subject, text }) {
      log(`MAIL> ${JSON.stringify({ to, subject, text })}`);
    },
  };
}
