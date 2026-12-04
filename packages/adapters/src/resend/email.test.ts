import { describe, expect, it, vi } from 'vitest';
import { createResendMailer } from './email.ts';

const mail = {
  to: 'user@example.com',
  subject: 'Tu código de Temari',
  text: 'Código 123456',
  idempotencyKey: 'evt_otp_1',
};

function fakeFetch(status = 200, body = '{"id":"email_1"}') {
  return vi.fn(async () => new Response(body, { status })) as unknown as typeof fetch
    & ReturnType<typeof vi.fn>;
}

describe('createResendMailer', () => {
  it('posts the mail with the api key and the event idempotency key', async () => {
    const fetchImpl = fakeFetch();
    const send = createResendMailer({
      apiKey: 're_test', from: 'Temari <no-reply@temari.example>', fetchImpl,
    });

    await send.send(mail);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = (fetchImpl as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.resend.com/emails');
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({
      Authorization: 'Bearer re_test',
      'Content-Type': 'application/json',
      'Idempotency-Key': 'evt_otp_1',
    });
    expect(JSON.parse(init.body as string)).toEqual({
      from: 'Temari <no-reply@temari.example>',
      to: mail.to,
      subject: mail.subject,
      text: mail.text,
    });
  });

  it('omits the idempotency header when no event id is given', async () => {
    const fetchImpl = fakeFetch();
    const send = createResendMailer({ apiKey: 're_test', from: 'a@example.com', fetchImpl });

    await send.send({ to: mail.to, subject: mail.subject, text: mail.text });

    const [, init] = (fetchImpl as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toBeUndefined();
  });

  it('throws a sanitized error on a provider rejection', async () => {
    const fetchImpl = fakeFetch(401, '{"name":"invalid_api_key","message":"bad re_test for 123456"}');
    const send = createResendMailer({ apiKey: 're_test', from: 'a@example.com', fetchImpl });

    await expect(send.send(mail)).rejects.toThrow('resend 401 invalid_api_key');
    const error = await send.send(mail).catch((caught: unknown) => String(caught));
    expect(error).not.toContain('re_test');
    expect(error).not.toContain('123456');
  });

  it('turns network failures into a retryable error without leaking the key', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('socket hang up with re_test');
    }) as unknown as typeof fetch;
    const send = createResendMailer({ apiKey: 're_test', from: 'a@example.com', fetchImpl });

    await expect(send.send(mail)).rejects.toThrow('resend request failed');
  });
});
