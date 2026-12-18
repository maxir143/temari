import {
  assistantDueV1,
  DEFAULT_ASSISTANT_KNOBS,
  FOLLOW_UP_PRESETS,
  leadIngestedV1,
  messageReceivedV1,
  accountFromSource,
  type CommandName,
  type EventEnvelope,
  type EventType,
  type FollowUpPreset,
  type ModelSlot,
} from '@temari/contracts';
import {
  executeCommand,
  loadAssistantContext,
  loadAssistantTurn,
  loadConversationConfig,
  nextSendableAt,
  type CommandContext,
  type Db,
  type Handler,
} from '@temari/core';
import { RetryableError } from '@temari/adapters';
import type { LanguageModel } from 'ai';
import { runAssistant, type AssistantRunDeps, type AssistantRunResult } from './run.ts';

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
  now?: () => Date;
};

export function createAssistantSubscribers<T extends AssistantSubscriberDeps>({
  db,
  model,
  modelId,
  modelFor,
  handlers,
  now = () => new Date(),
}: T): Partial<Record<EventType, Subscriber[]>> {
  async function resolveRun(
    accountId: string,
    leadId: string,
  ): Promise<{ resolved: AssistantModelSource; timezone: string } | null> {
    const context = await loadAssistantContext(db, accountId, leadId);
    if (!context || context.lead.assistantState !== 'active') return null;

    const resolved = model && modelId ? { model, modelId } : await modelFor?.(accountId, 'chat');
    if (!resolved) {
      // No hosted key: a run without the account's own slot is skipped, never billed elsewhere.
      // shortcut: a skipped event is done, so configuring a slot later does not replay it.
      console.log(JSON.stringify({ event: 'assistant_model_unavailable', lead_id: leadId }));
      return null;
    }
    return { resolved, timezone: context.timezone };
  }

  function scheduleContext(accountId: string, envelope: EventEnvelope): CommandContext {
    return {
      accountId,
      actor: { type: 'system', id: 'worker' },
      correlationId: envelope.id,
      idempotencyKey: `assistant.schedule:${envelope.id}`,
    };
  }

  async function followUpKnob(accountId: string, leadId: string): Promise<FollowUpPreset> {
    try {
      return (await loadConversationConfig(db, accountId, leadId)).knobs.follow_up;
    } catch (error) {
      if (error instanceof Error && error.message === 'conversation not found') {
        return DEFAULT_ASSISTANT_KNOBS.follow_up;
      }
      throw error;
    }
  }

  async function scheduleNext(
    accountId: string,
    envelope: EventEnvelope,
    leadId: string,
    knobsFollowUp: FollowUpPreset,
    options: { step: number; silenceFrom: Date; afterMessageId: string; timezone: string },
  ): Promise<void> {
    const preset = FOLLOW_UP_PRESETS[knobsFollowUp];
    let hours: number | null = null;
    if (options.step < preset.steps_hours.length) {
      hours = preset.steps_hours[options.step]!;
    } else if (preset.handoff_after_hours !== null && options.step === preset.steps_hours.length) {
      hours = preset.handoff_after_hours;
    }
    if (hours === null) return;
    const at = nextSendableAt(
      new Date(options.silenceFrom.getTime() + hours * 3_600_000),
      options.timezone,
    );
    await executeCommand(db, 'assistant.schedule', {
      lead_id: leadId,
      purpose: 'follow_up',
      step: options.step,
      silence_from: options.silenceFrom.toISOString(),
      after_message_id: options.afterMessageId,
      at: at.toISOString(),
    }, scheduleContext(accountId, envelope), handlers);
  }

  async function startChain(
    accountId: string,
    envelope: EventEnvelope,
    leadId: string,
    result: AssistantRunResult,
    timezone: string,
  ): Promise<void> {
    if (result.status !== 'replied' || !result.messageId) return;
    const knob = await followUpKnob(accountId, leadId);
    await scheduleNext(accountId, envelope, leadId, knob, {
      step: 0,
      silenceFrom: now(),
      afterMessageId: result.messageId,
      timezone,
    });
  }

  /** Reschedule a due step fired inside quiet hours; true when it was deferred. */
  async function deferIfQuiet(
    accountId: string,
    envelope: EventEnvelope,
    leadId: string,
    purpose: 'first_contact' | 'follow_up',
    step: number,
    due: { silence_from?: string; after_message_id?: string },
    timezone: string,
    current: Date,
  ): Promise<boolean> {
    const sendableAt = nextSendableAt(current, timezone);
    if (sendableAt.getTime() <= current.getTime()) return false;
    await executeCommand(db, 'assistant.schedule', {
      lead_id: leadId,
      purpose,
      step,
      ...(due.silence_from === undefined ? {} : { silence_from: due.silence_from }),
      ...(due.after_message_id === undefined ? {} : { after_message_id: due.after_message_id }),
      at: sendableAt.toISOString(),
    }, scheduleContext(accountId, envelope), handlers);
    return true;
  }

  /** A lead wrote in: answer on the owned conversation. */
  async function answer(envelope: EventEnvelope): Promise<void> {
    const { lead_id } = messageReceivedV1.data.parse(envelope.data);
    const accountId = accountFromSource(envelope.source);
    if (!accountId) throw new Error('assistant event has no account');

    const run = await resolveRun(accountId, lead_id);
    if (!run) return;

    const result = await runAssistant({ db, ...run.resolved, handlers }, {
      accountId,
      leadId: lead_id,
      purpose: 'reply',
      correlationId: envelope.id,
    });
    if (result.status === 'busy') throw new RetryableError('assistant lease busy');
    await startChain(accountId, envelope, lead_id, result, run.timezone);
  }

  /** A new lead arrived: make first contact; csv imports must not message old leads. */
  async function firstContact(envelope: EventEnvelope): Promise<void> {
    const { lead_id, source } = leadIngestedV1.data.parse(envelope.data);
    if (source === 'csv') return;
    const accountId = accountFromSource(envelope.source);
    if (!accountId) throw new Error('assistant event has no account');

    const run = await resolveRun(accountId, lead_id);
    if (!run) return;

    const current = now();
    if (await deferIfQuiet(accountId, envelope, lead_id, 'first_contact', 0, {}, run.timezone, current)) return;

    const result = await runAssistant({ db, ...run.resolved, handlers }, {
      accountId,
      leadId: lead_id,
      purpose: 'first_contact',
      correlationId: envelope.id,
    });
    if (result.status === 'busy') throw new RetryableError('assistant lease busy');
    await startChain(accountId, envelope, lead_id, result, run.timezone);
  }

  /** A scheduled assistant step is due. */
  async function due(envelope: EventEnvelope): Promise<void> {
    const { lead_id, purpose, step, silence_from, after_message_id } = assistantDueV1.data.parse(envelope.data);
    const accountId = accountFromSource(envelope.source);
    if (!accountId) throw new Error('assistant event has no account');

    const current = now();

    // The final handoff is a plain command: it must run even when the account has no model slot.
    if (purpose === 'follow_up') {
      const knob = await followUpKnob(accountId, lead_id);
      const preset = FOLLOW_UP_PRESETS[knob];
      if (preset.handoff_after_hours !== null && step === preset.steps_hours.length) {
        const turn = await loadAssistantTurn(db, accountId, lead_id);
        if (!turn) return;
        if (await deferIfQuiet(accountId, envelope, lead_id, purpose, step, { silence_from, after_message_id }, turn.context.timezone, current)) return;
        if (turn.context.lead.assistantState !== 'active' || turn.context.lead.stage === 'trash' || turn.newestMessageId !== after_message_id) return;
        // shortcut: the final handoff runs without the lease; a lead writing in the same second may still be handed off, move it under runAssistant if pilots show it.
        await executeCommand(db, 'lead.handoff', {
          lead_id,
          reason: 'no reply',
        }, {
          accountId,
          actor: { type: 'assistant', id: 'assistant' },
          scopes: ['leads:write'],
          correlationId: envelope.id,
        }, handlers);
        return;
      }
    }

    const run = await resolveRun(accountId, lead_id);
    if (!run) return;

    if (await deferIfQuiet(accountId, envelope, lead_id, purpose, step, { silence_from, after_message_id }, run.timezone, current)) return;

    if (purpose === 'first_contact') {
      const result = await runAssistant({ db, ...run.resolved, handlers }, {
        accountId,
        leadId: lead_id,
        purpose: 'first_contact',
        correlationId: envelope.id,
      });
      if (result.status === 'busy') throw new RetryableError('assistant lease busy');
      await startChain(accountId, envelope, lead_id, result, run.timezone);
      return;
    }

    const knob = await followUpKnob(accountId, lead_id);
    const preset = FOLLOW_UP_PRESETS[knob];
    const silenceFrom = new Date(silence_from ?? current.toISOString());
    if (step < preset.steps_hours.length) {
      const result = await runAssistant({ db, ...run.resolved, handlers }, {
        accountId,
        leadId: lead_id,
        purpose: 'follow_up',
        ...(after_message_id === undefined ? {} : { afterMessageId: after_message_id }),
        correlationId: envelope.id,
      });
      if (result.status === 'busy') throw new RetryableError('assistant lease busy');
      if (result.status === 'replied' && result.messageId) {
        await scheduleNext(accountId, envelope, lead_id, knob, {
          step: step + 1,
          silenceFrom,
          afterMessageId: result.messageId,
          timezone: run.timezone,
        });
      }
      return;
    }
  }

  return {
    'temari.message.received.v1': [answer],
    'temari.lead.ingested.v1': [firstContact],
    'temari.assistant.due.v1': [due],
  };
}
