import { z } from 'zod';
import type { MessageChannel, MessageStatus } from '@temari/contracts';

const WHATSAPP_PREFIX = 'whatsapp:';
const MAX_BODY = 10_000;
const MEDIA_MARKER = '\n[media]';

const inboundSchema = z.object({
  MessageSid: z.string().min(1).max(200),
  AccountSid: z.string().min(1).max(200),
  From: z.string().min(1).max(254),
  Body: z.string().max(10_000).optional().default(''),
  NumMedia: z.coerce.number().int().nonnegative().optional().default(0),
}).passthrough();

const statusSchema = z.object({
  MessageSid: z.string().min(1).max(200),
  AccountSid: z.string().min(1).max(200),
  MessageStatus: z.enum([
    'queued', 'sending', 'sent', 'delivered', 'read', 'undelivered', 'failed',
  ]),
  ErrorCode: z.string().optional(),
}).passthrough();

export type TwilioInbound = {
  messageSid: string;
  accountSid: string;
  channel: Exclude<MessageChannel, 'email'>;
  from: string;
  body: string;
};

export type TwilioStatusUpdate = {
  messageSid: string;
  accountSid: string;
  status: MessageStatus;
  error?: string;
};

/** Twilio expects an empty TwiML response for both inbound and status webhooks. */
export const TWILIO_RESPONSE = '<?xml version="1.0" encoding="UTF-8"?><Response/>';

export function parseTwilioInbound(params: URLSearchParams): TwilioInbound | null {
  const parsed = inboundSchema.safeParse(Object.fromEntries(params));
  if (!parsed.success) return null;
  const { MessageSid, AccountSid, From, Body, NumMedia } = parsed.data;
  const whatsapp = From.startsWith(WHATSAPP_PREFIX);
  const from = whatsapp ? From.slice(WHATSAPP_PREFIX.length) : From;
  if (!from) return null;
  const body = NumMedia > 0
    ? `${Body.slice(0, MAX_BODY - MEDIA_MARKER.length)}${MEDIA_MARKER}`
    : Body.slice(0, MAX_BODY);
  return {
    messageSid: MessageSid,
    accountSid: AccountSid,
    channel: whatsapp ? 'whatsapp' : 'sms',
    from,
    body,
  };
}

export function mapTwilioStatus(status: z.infer<typeof statusSchema>['MessageStatus']): MessageStatus {
  if (status === 'sending') return 'sent';
  if (status === 'undelivered') return 'failed';
  return status;
}

export function parseTwilioStatus(params: URLSearchParams): TwilioStatusUpdate | null {
  const parsed = statusSchema.safeParse(Object.fromEntries(params));
  if (!parsed.success) return null;
  const { MessageSid, AccountSid, MessageStatus: status, ErrorCode } = parsed.data;
  const code = ErrorCode && /^\d+$/.test(ErrorCode) ? ErrorCode : '0';
  const needsError = status === 'failed' || status === 'undelivered';
  return {
    messageSid: MessageSid,
    accountSid: AccountSid,
    status: mapTwilioStatus(status),
    ...(needsError ? { error: `twilio ${status} ${code}` } : {}),
  };
}
