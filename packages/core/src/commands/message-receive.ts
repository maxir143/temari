import { messageReceive } from '@temari/contracts';
import { and, eq, sql } from 'drizzle-orm';
import { receiveMessage } from '../conversations/receive.ts';
import { messages } from '../db/schema.ts';
import type { Handler } from '../pipeline.ts';

export const messageReceiveHandler: Handler = async (tx, input, ctx) => {
  const parsed = messageReceive.input.parse(input);
  const { external, ...received } = parsed;
  const result = await receiveMessage(tx, received, ctx);
  if (external && result.created && ctx.accountId) {
    const meta = {
      ...(external.source !== undefined ? { external_source: external.source } : {}),
      ...(external.channel !== undefined ? { external_channel: external.channel } : {}),
    };
    if (Object.keys(meta).length > 0) {
      await tx.update(messages)
        .set({ meta: sql`${messages.meta} || ${JSON.stringify(meta)}::jsonb` })
        .where(and(
          eq(messages.id, result.output.message_id),
          eq(messages.accountId, ctx.accountId),
        ));
    }
  }
  return result;
};
