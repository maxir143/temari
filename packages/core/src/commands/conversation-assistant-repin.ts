import { conversationAssistantRepin } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { assistantConfigs, conversations } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

/**
 * Manual re-pin of one conversation to any version of the account (active or not):
 * sets the pin and cuts over (`context_from = now()`), so the model reads only the
 * messages after it plus the session's saved facts. A pin never moves on its own.
 */
export const conversationAssistantRepinHandler: Handler = async (tx, input, ctx) => {
  const parsed = conversationAssistantRepin.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  const accountId = ctx.accountId;

  const [session] = await tx.select({ id: conversations.id })
    .from(conversations)
    .where(and(
      eq(conversations.id, parsed.conversation_id),
      eq(conversations.accountId, accountId),
    ))
    .limit(1);
  if (!session) throw new CommandError('not_found', 'conversation_not_found');

  const [config] = await tx.select({ id: assistantConfigs.id })
    .from(assistantConfigs)
    .where(and(
      eq(assistantConfigs.id, parsed.config_id),
      eq(assistantConfigs.accountId, accountId),
    ))
    .limit(1);
  if (!config) throw new CommandError('invalid_input', 'config_id must belong to the account');

  await tx.update(conversations)
    .set({
      assistantConfigId: parsed.config_id,
      contextFrom: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(conversations.id, session.id));

  return { output: { conversation_id: parsed.conversation_id, config_id: parsed.config_id }, events: [] };
};
