import {
  MessageChannel, MessageService, leadMessages, localeForCountry, type MediaLink,
} from '@temari/contracts';
import { executeQuery, type CommandContext, type Db } from '@temari/core';
import { z } from 'zod';

/** Tool output carries a slice of each body, never the whole thread. */
const BODY_CHARS = 500;

/** Escape lead-supplied media text and URLs like other lead data in the prompt. */
export function escapeLeadText(value: string): string {
  return value.replace(/</g, '\\u003c');
}

const MEDIA_TYPE_LABEL: Record<MediaLink['type'], string> = {
  image: 'imagen',
  video: 'video',
  audio: 'audio',
  web_page: 'página web',
  file: 'archivo',
};

/** One text marker per media link, appended after the message body for the model. */
export function mediaLinkMarkers(links: readonly MediaLink[]): string {
  return links.map((link) => {
    const label = MEDIA_TYPE_LABEL[link.type];
    if (link.text !== undefined) return `[${label}: ${escapeLeadText(link.text)}]`;
    // shortcut: images reach the model as text only, send image parts when a model slot declares vision.
    return `[${label} sin descripción: ${escapeLeadText(link.url)}]`;
  }).join(' ');
}

/** Message text as the model reads it: body plus media link markers. */
export function renderMessageText(
  body: string,
  attachments: readonly MediaLink[],
  maxChars: number,
): string {
  const sliced = body.slice(0, maxChars);
  if (attachments.length === 0) return sliced;
  const markers = mediaLinkMarkers(attachments);
  return sliced === '' ? markers : `${sliced} ${markers}`;
}

export const listMessagesInput = z.object({
  channel: MessageChannel.optional(),
  service: MessageService.optional(),
  cursor: z.string().max(1000).optional(),
  limit: z.number().int().min(1).max(50).default(20),
});

export const searchMessagesInput = z.object({
  term: z.string().trim().min(1).max(100),
  channel: MessageChannel.optional(),
  service: MessageService.optional(),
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
  message: { createdAt: Date | string; channel: string; service?: string | null },
  locale: string,
  timeZone: string,
): string {
  const date = new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone,
  }).format(new Date(message.createdAt));
  return `[registrado por el corredor, ${date}, ${message.service ?? message.channel}] `;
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
      previous_versions: message.previous_versions.map((version) => ({
        ...version,
        body: version.body.slice(0, BODY_CHARS),
      })),
      reply_to: message.reply_to && {
        ...message.reply_to,
        text: message.reply_to.text?.slice(0, BODY_CHARS) ?? null,
      },
      attachments: message.attachments.map((link) => ({
        type: link.type,
        url: link.url,
        ...(link.text === undefined ? {} : { text: link.text }),
      })),
      body: `${message.logged && locale && timeZone
        ? loggedMessagePrefix({ createdAt: message.created_at, channel: message.channel, service: message.service }, locale, timeZone)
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
    service: parsed.service,
    limit: parsed.limit,
  });
}
