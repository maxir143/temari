import { MessageChannel, leadMessages } from '@temari/contracts';
import { executeQuery, type CommandContext, type Db } from '@temari/core';
import { z } from 'zod';

/** Tool output carries a slice of each body, never the whole thread. */
const BODY_CHARS = 500;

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
};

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
  return {
    ok: true,
    messages: page.messages.map((message) => ({
      ...message,
      body: message.body.slice(0, BODY_CHARS),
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
