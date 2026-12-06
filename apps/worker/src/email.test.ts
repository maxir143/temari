import { describe, expect, it, vi } from 'vitest';
import { createMailer } from './email.ts';

const mail = { to: 'user@example.com', subject: 'code', text: '123456', idempotencyKey: 'evt_1' };

describe('createMailer', () => {
  it('prints the whole mail to the worker log in dev', async () => {
    const log = vi.fn();
    const mailer = createMailer({ provider: 'console', log });

    await mailer.send(mail);

    expect(log).toHaveBeenCalledOnce();
    const printed = JSON.parse(String(log.mock.calls[0]?.[0]).replace(/^MAIL> /, ''));
    expect(printed).toEqual({
      to: 'user@example.com', subject: 'code', text: '123456',
    });
  });

  it('uses Resend when configured', async () => {
    const fetchImpl = vi.fn(async () => new Response('{"id":"email_1"}', { status: 200 })) as unknown as typeof fetch
      & ReturnType<typeof vi.fn>;
    const mailer = createMailer({
      provider: 'resend',
      from: 'Temari <no-reply@temari.example>',
      resendApiKey: 're_test',
      fetchImpl,
    });

    await mailer.send(mail);

    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.resend.com/emails');
    expect(init.headers).toMatchObject({ Authorization: 'Bearer re_test', 'Idempotency-Key': 'evt_1' });
  });

  it('fails closed when Resend is selected without credentials', () => {
    expect(() => createMailer({ provider: 'resend' })).toThrow('RESEND_API_KEY is required');
    expect(() => createMailer({ provider: 'resend', resendApiKey: 're_test' })).toThrow(
      'MAIL_FROM is required',
    );
    expect(() => createMailer({ provider: 'smtp' as 'console' })).toThrow('EMAIL_PROVIDER is invalid');
  });
});
