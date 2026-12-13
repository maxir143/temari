import type { MessageChannel } from './mapper.ts';

/** What a sender needs from the session: where the lead sits on the transport side. */
export type OutboundConversation = {
  id: string;
  channel: string;
  leadAddress: string | null;
  connectionId: string | null;
  transportRef: string | null;
};

export type OutboundMessage = {
  id: string;
  body: string;
};

export type SendResult = { transportMessageId: string };

/** One transport's outbound call. A failure throws; a retryable one throws RetryableError. */
export type ChannelSender = {
  send(conversation: OutboundConversation, message: OutboundMessage): Promise<SendResult>;
};

export type ChannelSenders = Record<MessageChannel, ChannelSender>;

/** One recorded dispatch, so a test can assert the route the worker actually used. */
export type SentMessage = {
  channel: MessageChannel;
  conversation: OutboundConversation;
  message: OutboundMessage;
};

/**
 * Dev-only transports: no vendor HTTP and no credentials, a deterministic id so a
 * test can assert the delivery without mocking the provider.
 */
export function createFakeSenders(sent: SentMessage[] = []): ChannelSenders {
  const sender = (channel: MessageChannel): ChannelSender => ({
    async send(conversation, message) {
      sent.push({ channel, conversation, message });
      return { transportMessageId: `test-${channel}-${message.id}` };
    },
  });
  return { whatsapp: sender('whatsapp'), sms: sender('sms'), email: sender('email') };
}
