import {
  messageReceivedV1,
  accountFromSource,
  type CommandName,
  type EventEnvelope,
  type EventType,
  type ModelSlot,
} from '@temari/contracts';
import { loadAssistantContext, type Db, type Handler } from '@temari/core';
import type { LanguageModel } from 'ai';
import { runAssistant, type AssistantRunDeps } from './run.ts';

type Subscriber = (envelope: EventEnvelope) => Promise<void>;

export type AssistantModelSource = Pick<
  AssistantRunDeps, 'model' | 'modelId' | 'slot' | 'provider'
>;

/** Tests pass a model directly; the worker resolves one per account and slot. */
export type AssistantSubscriberDeps = {
  db: Db;
  model?: LanguageModel;
  modelId?: string;
  modelFor?: (accountId: string, slot: ModelSlot) => Promise<AssistantModelSource | null>;
  handlers?: Partial<Record<CommandName, Handler>>;
};

/** A lead wrote in: answer on the owned conversation. This is the only inbound path. */
export function createAssistantSubscribers<T extends AssistantSubscriberDeps>({
  db,
  model,
  modelId,
  modelFor,
  handlers,
}: T): Partial<Record<EventType, Subscriber[]>> {
  async function answer(envelope: EventEnvelope): Promise<void> {
    const { lead_id } = messageReceivedV1.data.parse(envelope.data);
    const accountId = accountFromSource(envelope.source);
    if (!accountId) throw new Error('assistant event has no account');

    const context = await loadAssistantContext(db, accountId, lead_id);
    if (!context || context.lead.assistantState !== 'active') return;

    const resolved = model && modelId ? { model, modelId } : await modelFor?.(accountId, 'chat');
    if (!resolved) {
      // No hosted key: a run without the account's own slot is skipped, never billed elsewhere.
      // shortcut: a skipped event is done, so configuring a slot later does not replay it.
      console.log(JSON.stringify({ event: 'assistant_model_unavailable', lead_id }));
      return;
    }

    await runAssistant({ db, ...resolved, handlers }, {
      accountId,
      leadId: lead_id,
      purpose: 'reply',
      correlationId: envelope.id,
    });
  }

  return { 'temari.message.received.v1': [answer] };
}
