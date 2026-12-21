import {
  MessageChannel, leadMessages, localeForCountry, type MessageAttachment,
} from '@temari/contracts';
import { executeQuery, type CommandContext, type Db } from '@temari/core';
import { z } from 'zod';

/** Tool output carries a slice of each body, never the whole thread. */
const BODY_CHARS = 500;

/** Escape lead-supplied attachment text like other lead data in the prompt. */
function escapeLeadText(value: string): string {
  return value.replace(/</g, '\\u003c');
}

/** One text marker per attachment, appended after the message body for the model. */
export function attachmentMarkers(attachments: readonly MessageAttachment[]): string {
  return attachments.map((attachment) => {
    switch (attachment.kind) {
      case 'image':
        // shortcut: images reach the model as captions only, send image parts when a model slot declares vision.
        return `[imagen: ${escapeLeadText(attachment.caption ?? attachment.name ?? 'sin descripción')}]`;
      case 'audio':
        return `[audio: ${escapeLeadText(attachment.transcript ?? 'sin transcripción')}]`;
      case 'video':
        return `[video: ${escapeLeadText(attachment.caption ?? attachment.name ?? 'sin descripción')}]`;
      case 'file':
        return `[archivo: ${escapeLeadText(attachment.name ?? attachment.mime ?? 'sin nombre')}]`;
    }
  }).join(' ');
}

/** Message text as the model reads it: body plus host attachment markers. */
export function renderMessageText(
  body: string,
  attachments: readonly MessageAttachment[],
  maxChars: number,
): string {
  const sliced = body.slice(0, maxChars);
  if (attachments.length === 0) return sliced;
  const markers = attachmentMarkers(attachments);
  return sliced === '' ? markers : `${sliced} ${markers}`;
}

export const listMessagesInput = z.object({
  channel: MessageChannel.optional(),
  cursor: z.string().max(1000).optional(),
  limit: z.number().int().min(1).max(50).default(20),
});

export const searchMessagesInput = z.object({
  term: z.string().trim().min(1).max(100),
  channel: MessageChannel.optional(),
  limit: z.number().int().min(1).max(20).default(10),
});

/** The assistant reads only its own lead, through the same scoped query a user does. */
export type ThreadActor = {
  db: Db;
  ctx: CommandContext;
  leadId: string;
  /** Cutover mark (ISO datetime); when set the tools cannot read past it. */
  since?: string | null;
  locale?: 'es-MX' | 'es-ES';
  timeZone?: string;
};

/** How the model tells a host-logged message apart from one Temari sent or received. */
export function loggedMessagePrefix(
  message: { createdAt: Date | string; channel: string },
  locale: string,
  timeZone: string,
): string {
  const date = new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone,
  }).format(new Date(message.createdAt));
  return `[registrado por el corredor, ${date}, ${message.channel}] `;
}

type Page = z.infer<typeof leadMessages.output>;
export type ThreadPage = {
  ok: true;
  messages: Page['messages'];
  next_cursor: string | null;
};

async function read(actor: ThreadActor, input: Record<string, unknown>): Promise<ThreadPage> {
  const page = await executeQuery(actor.db, 'lead.messages', {
    lead_id: actor.leadId,
    ...(actor.since ? { since: actor.since } : {}),
    ...input,
  }, actor.ctx) as Page;
  let locale = actor.locale;
  let timeZone = actor.timeZone;
  if (page.messages.some((message) => message.logged) && (!locale || !timeZone)) {
    const me = await executeQuery(actor.db, 'account.me', {}, actor.ctx) as
      { account: { country: string; timezone: string } };
    locale ??= localeForCountry(me.account.country);
    timeZone ??= me.account.timezone;
  }
  return {
    ok: true,
    messages: page.messages.map((message) => ({
      ...message,
      body: `${message.logged && locale && timeZone
        ? loggedMessagePrefix({ createdAt: message.created_at, channel: message.channel }, locale, timeZone)
        : ''}${renderMessageText(message.body, message.attachments, BODY_CHARS)}`,
    })),
    next_cursor: page.next_cursor,
  };
}

/** Newest first, so the model reads the recent turns without paging. */
export async function listMessages(
  actor: ThreadActor,
  input: unknown = {},
): Promise<ThreadPage> {
  return read(actor, listMessagesInput.parse(input));
}

export async function searchMessages(
  actor: ThreadActor,
  input: unknown,
): Promise<ThreadPage> {
  const parsed = searchMessagesInput.parse(input);
  return read(actor, {
    search: parsed.term,
    channel: parsed.channel,
    limit: parsed.limit,
  });
}
