import { describe, expect, it } from 'vitest';
import { mapInboundMessage } from './mapper.ts';

describe('mapInboundMessage', () => {
  it('maps a whatsapp payload and keeps the provider conversation as the thread ref', () => {
    expect(mapInboundMessage('whatsapp', {
      from: '+525512345678',
      text: { body: 'Hola' },
      id: 'wamid_1',
      conversation_id: 'wa_thread_1',
    })).toEqual({
      fromAddress: '+525512345678',
      body: 'Hola',
      transportMessageId: 'wamid_1',
      transportRef: 'wa_thread_1',
    });
  });

  it('maps a twilio sms payload', () => {
    expect(mapInboundMessage('sms', {
      From: '+525512345678',
      Body: 'Sigo interesado',
      MessageSid: 'SM1',
    })).toEqual({
      fromAddress: '+525512345678',
      body: 'Sigo interesado',
      transportMessageId: 'SM1',
    });
  });

  it('maps an email payload and keeps the mail thread', () => {
    expect(mapInboundMessage('email', {
      from: 'ana@example.com',
      text: '¿Sigue disponible?',
      message_id: '<abc@mail>',
      thread_id: 'thr_1',
    })).toEqual({
      fromAddress: 'ana@example.com',
      body: '¿Sigue disponible?',
      transportMessageId: '<abc@mail>',
      transportRef: 'thr_1',
    });
  });

  it('throws on a payload that does not match the channel', () => {
    expect(() => mapInboundMessage('sms', { from: 'x', body: 'y' })).toThrow();
  });
});
