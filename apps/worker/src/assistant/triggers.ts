import type { LanguageModel } from 'ai';
import {
  accountFromSource,
  type Actor,
  type CommandName,
  type ModelSlot,
  type EventEnvelope,
  type EventType,
  leadIngestedV1,
  localeForCountry,
  messageReceivedV1,
} from '@temari/contracts';
import {
  executeCommand,
  findAssistantChannels,
  isSimulatedAddress,
  loadAssistantContext,
  type CommandContext,
  type Db,
  type Handler,
} from '@temari/core';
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
};

const systemActor: Actor = { type: 'system', id: 'worker' };
const assistantActor: Actor = { type: 'assistant', id: 'assistant' };

function logRun(leadId: string, result: AssistantRunResult): void {
  console.log(JSON.stringify({
    event: 'assistant.run',
    lead_id: leadId,
    status: result.status,
    reason: result.reason ?? null,
  }));
}

/** Subscribers that start the assistant on a new lead or a lead reply. */
export function createAssistantSubscribers<T extends AssistantSubscriberDeps>({
  db,
  model,
  modelId,
  modelFor,
  handlers,
}: T): Partial<Record<EventType, Subscriber[]>> {
  async function accountModel(accountId: string, slot: ModelSlot): Promise<AssistantModelSource | null> {
    if (modelFor) return modelFor(accountId, slot);
    return model && modelId ? { model, modelId, slot, provider: 'openai' } : null;
  }

  async function firstContact(envelope: EventEnvelope): Promise<void> {
    const { lead_id } = leadIngestedV1.data.parse(envelope.data);
    const accountId = accountFromSource(envelope.source);
    if (!accountId) throw new Error('assistant event has no account');
    const systemCtx: CommandContext = {
      accountId, actor: systemActor, correlationId: envelope.id,
    };
    const assistantCtx: CommandContext = {
      accountId,
      actor: assistantActor,
      scopes: ['leads:write'],
      correlationId: envelope.id,
    };

    const context = await loadAssistantContext(db, accountId, lead_id);
    if (!context || context.lead.assistantState !== 'active') return;
    if (context.messages.some((message) => message.direction === 'outbound')) return;

    const available = await findAssistantChannels(db, accountId);
    if (!available) return;
    const locale = localeForCountry(available.country);
    const phone = context.contacts.find((contact) => contact.kind === 'phone');
    const twilio = phone
      ? available.channels.find((channel) => channel.source === 'twilio')
      : undefined;

    // Reserved test contacts are routed to the simulated connection, even when Twilio
    // or a mailbox is configured. The assistant still runs for real to produce the body.
    const simulated = available.channels.find((channel) => channel.source === 'simulated');
    if (simulated && phone && isSimulatedAddress(phone.value, 'whatsapp', available.country)) {
      const resolved = await accountModel(accountId, 'chat');
      if (!resolved) return;
      const result = await runAssistant({ db, ...resolved, locale, handlers }, {
        accountId,
        leadId: lead_id,
        purpose: 'first_contact',
        target: { channel: 'whatsapp', connectionId: simulated.connectionId, to: phone.value },
        correlationId: envelope.id,
      });
      if (result.status === 'busy') throw new Error('assistant busy');
      logRun(lead_id, result);
      return;
    }
    if (simulated) {
      const emailContact = context.contacts.find((contact) => contact.kind === 'email');
      if (emailContact && isSimulatedAddress(emailContact.value, 'email', available.country)) {
        const resolved = await accountModel(accountId, 'chat');
        if (!resolved) return;
        const result = await runAssistant({ db, ...resolved, locale, handlers }, {
          accountId,
          leadId: lead_id,
          purpose: 'first_contact',
          target: { channel: 'email', connectionId: simulated.connectionId, to: emailContact.value },
          correlationId: envelope.id,
        });
        if (result.status === 'busy') throw new Error('assistant busy');
        logRun(lead_id, result);
        return;
      }
    }

    if (phone && twilio) {
      const claim = await executeCommand(
        db,
        'lead.assistant_claim',
        { lead_id, ttl_seconds: 180 },
        systemCtx,
        handlers,
      ) as { run_id: string | null };
      if (!claim.run_id) throw new Error('assistant busy');

      try {
        // A reply may have landed while we looked up the channel: re-check under the lease.
        const claimed = await loadAssistantContext(db, accountId, lead_id);
        if (!claimed || claimed.lead.assistantState !== 'active'
          || claimed.messages.some((message) => message.direction === 'outbound')) return;
        await executeCommand(db, 'message.send', {
          lead_id,
          channel: 'whatsapp',
          connection_id: twilio.connectionId,
          template_key: 'welcome',
          template_vars: { name: claimed.lead.name ?? '' },
        }, assistantCtx, handlers);
      } finally {
        await executeCommand(db, 'lead.assistant_release', {
          lead_id,
          run_id: claim.run_id,
        }, systemCtx, handlers);
      }
      return;
    }

    const email = context.contacts.find((contact) => contact.kind === 'email');
    const mailbox = email
      ? available.channels.find((channel) => channel.source === 'gmail' || channel.source === 'outlook')
      : undefined;
    if (email && mailbox) {
      const resolved = await accountModel(accountId, 'chat');
      if (!resolved) return;
      const result = await runAssistant({ db, ...resolved, locale, handlers }, {
        accountId,
        leadId: lead_id,
        purpose: 'first_contact',
        target: { channel: 'email', connectionId: mailbox.connectionId, to: email.value },
        correlationId: envelope.id,
      });
      if (result.status === 'busy') throw new Error('assistant busy');
      logRun(lead_id, result);
      return;
    }

    console.log(JSON.stringify({ event: 'assistant.no_channel', lead_id }));
  }

  async function reply(envelope: EventEnvelope): Promise<void> {
    const { conversation_id, lead_id } = messageReceivedV1.data.parse(envelope.data);
    const accountId = accountFromSource(envelope.source);
    if (!accountId) throw new Error('assistant event has no account');

    const context = await loadAssistantContext(db, accountId, lead_id);
    if (!context || context.lead.assistantState !== 'active') return;
    const conversation = context.conversations.find((row) => row.id === conversation_id);
    if (!conversation) return;

    const { channel, connectionId, leadAddress } = conversation;
    if (channel !== 'whatsapp' && channel !== 'sms' && channel !== 'email') return;
    const available = await findAssistantChannels(db, accountId);
    if (!available) return;
    const locale = localeForCountry(available.country);

    const resolved = await accountModel(accountId, 'chat');
    if (!resolved) return;
    const result = await runAssistant({ db, ...resolved, locale, handlers }, {
      accountId,
      leadId: lead_id,
      purpose: 'reply',
      target: { channel, connectionId, to: leadAddress },
      correlationId: envelope.id,
    });
    if (result.status === 'busy') throw new Error('assistant busy');
    logRun(lead_id, result);
  }

  return {
    'temari.lead.ingested.v1': [firstContact],
    'temari.message.received.v1': [reply],
  };
}
