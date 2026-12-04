import { createTransport } from 'nodemailer';

export type Mail = {
  to: string;
  subject: string;
  text: string;
};

export type Mailer = {
  send(mail: Mail): Promise<void>;
};

export function createMailer(smtpUrl: string, from: string): Mailer {
  const transport = createTransport(smtpUrl);

  return {
    async send({ to, subject, text }) {
      await transport.sendMail({ from, to, subject, text });
    },
  };
}
