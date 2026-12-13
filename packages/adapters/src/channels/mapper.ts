import { z } from 'zod';

export type MessageChannel = 'whatsapp' | 'sms' | 'email';

/**
 * One inbound message as the core understands it. The transport's payload and its
 * vocabulary die here: `message.receive` only ever sees this shape.
 */
export type InboundNeutralMessage = {
  fromAddress: string;
  body: string;
  transportMessageId: string;
  /** Provider thread the reply must stay in (mail thread, WhatsApp conversation). */
  transportRef?: string;
};

// Simple JSON payloads, one per channel, documented in ./README.md. A real vendor
// webhook needs its own parser; tests never call vendor HTTP.
const whatsappPayload = z.object({
  from: z.string().trim().min(1),
  text: z.object({ body: z.string().trim().min(1) }),
  id: z.string().trim().min(1),
  conversation_id: z.string().trim().min(1).optional(),
});

const smsPayload = z.object({
  From: z.string().trim().min(1),
  Body: z.string().trim().min(1),
  MessageSid: z.string().trim().min(1),
});

const emailPayload = z.object({
  from: z.string().trim().min(1),
  text: z.string().trim().min(1),
  message_id: z.string().trim().min(1),
  thread_id: z.string().trim().min(1).optional(),
});

/**
 * Translate one channel payload into the neutral inbound message. A shape mismatch
 * throws: the inbound record is blocked and replayable, nothing is guessed.
 */
export function mapInboundMessage(
  channel: MessageChannel,
  payload: unknown,
): InboundNeutralMessage {
  if (channel === 'whatsapp') {
    const parsed = whatsappPayload.parse(payload);
    return {
      fromAddress: parsed.from,
      body: parsed.text.body,
      transportMessageId: parsed.id,
      ...(parsed.conversation_id ? { transportRef: parsed.conversation_id } : {}),
    };
  }
  if (channel === 'sms') {
    const parsed = smsPayload.parse(payload);
    return {
      fromAddress: parsed.From,
      body: parsed.Body,
      transportMessageId: parsed.MessageSid,
    };
  }
  const parsed = emailPayload.parse(payload);
  return {
    fromAddress: parsed.from,
    body: parsed.text,
    transportMessageId: parsed.message_id,
    ...(parsed.thread_id ? { transportRef: parsed.thread_id } : {}),
  };
}
