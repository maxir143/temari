import { messageMediaDescribe, type MediaLink } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { messages } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

const ACTOR_TYPES = ['assistant', 'api_key', 'operator'] as const;

export const messageMediaDescribeHandler: Handler = async (tx, input, ctx) => {
  const parsed = messageMediaDescribe.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (!(ACTOR_TYPES as readonly string[]).includes(ctx.actor.type)) throw new CommandError('forbidden');
  const accountId = ctx.accountId;

  // Row lock: two concurrent describes of different links must both survive.
  const [stored] = await tx
    .select({ id: messages.id, attachments: messages.attachments })
    .from(messages)
    .where(and(eq(messages.id, parsed.message_id), eq(messages.accountId, accountId)))
    .limit(1)
    .for('update');
  if (!stored) throw new CommandError('not_found', 'message_not_found');

  const index = stored.attachments.findIndex((link) => link.url === parsed.url);
  if (index === -1) throw new CommandError('not_found', 'media_not_found');
  const current = stored.attachments[index]!;
  if (ctx.actor.type === 'assistant' && current.text !== undefined) {
    throw new CommandError('invalid_input', 'already_described');
  }

  const next: MediaLink[] = stored.attachments.map((link, i) =>
    i === index ? { ...link, text: parsed.text } : link);
  await tx.update(messages)
    .set({ attachments: next, updatedAt: new Date() })
    .where(and(eq(messages.id, stored.id), eq(messages.accountId, accountId)));

  return { output: { message_id: stored.id }, events: [] };
};
