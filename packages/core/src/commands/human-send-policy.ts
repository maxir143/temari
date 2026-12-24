import { eq } from 'drizzle-orm';
import type { Conversation } from '../conversations/conversation.ts';
import { accounts } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { EmittedEvent, Tx } from '../pipeline.ts';
import { transitionLeadToHandoff } from './lead-handoff-transition.ts';

/**
 * A human send (api_key or operator) to an active lead obeys the account's
 * `human_reply` setting: stop the assistant in the same transaction, or refuse
 * the send with `assistant_active` before anything is written.
 */
export async function applyHumanSendPolicy(
  tx: Tx,
  input: {
    accountId: string;
    leadId: string;
    assistantState: string;
    actorType: string;
    session: Pick<Conversation, 'id' | 'assistantConfigId' | 'tags'>;
  },
): Promise<EmittedEvent[]> {
  if (input.actorType !== 'api_key' && input.actorType !== 'operator') return [];
  if (input.assistantState !== 'active') return [];
  const [account] = await tx
    .select({ humanReply: accounts.humanReply })
    .from(accounts)
    .where(eq(accounts.id, input.accountId))
    .limit(1);
  if (!account) return [];
  if (account.humanReply === 'require_stop') {
    throw new CommandError('conflict', 'assistant_active');
  }
  return [await transitionLeadToHandoff(tx, {
    accountId: input.accountId,
    leadId: input.leadId,
    session: input.session,
    reason: 'human replied',
    note: null,
  })];
}
