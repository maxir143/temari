import { describe, expect, it, vi } from 'vitest';
import { createMailer } from './email.ts';

const mail = { to: 'user@example.com', subject: 'code', text: '123456', idempotencyKey: 'evt_1' };

describe('createMailer', () => {
  it('prints the whole mail to the worker log', async () => {
    const log = vi.fn();
    const mailer = createMailer({ log });

    await mailer.send(mail);

    expect(log).toHaveBeenCalledOnce();
    const printed = JSON.parse(String(log.mock.calls[0]?.[0]).replace(/^MAIL> /, ''));
    expect(printed).toEqual({
      to: 'user@example.com', subject: 'code', text: '123456',
    });
  });
});
