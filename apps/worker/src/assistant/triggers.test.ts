import { EventEnvelope, type EventType } from '@temari/contracts';
import { executeCommand, newId, type Db } from '@temari/core';
import { schema } from '@temari/core/testing';;
import { createTestDb } from '@temari/core/testing';
import { MockLanguageModelV4 } from 'ai/test';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMappers } from '../mappers.ts';
import { createSubscribers } from '../subscribers.ts';

const ACCOUNT = '018f0000-0000-7000-8000-00000000000a';
const MODEL_ID = 'mock-model';
const PHONE = '+525512345678';
const EMAIL = 'ana@correo.test';

type SeedOptions = {
  country?: 'MX' | 'ES';
  phone?: boolean;
  email?: boolean;
  twilio?: boolean;
  gmail?: boolean;
  assistantState?: string;
  lease?: boolean;
};

type Seed = {
  leadId: string;
  twilioConnectionId: string | null;
  gmailConnectionId: string | null;
};

async function seed(db: Db, options: SeedOptions = {}): Promise<Seed> {
  await db.insert(schema.accounts).values({
    id: ACCOUNT,
    name: 'Test broker',
    country: options.country ?? 'MX',
    timezone: options.country === 'ES' ? 'Europe/Madrid' : 'America/Mexico_City',
  });
  const leadId = newId();
  await db.insert(schema.leads).values({
    id: leadId,
    accountId: ACCOUNT,
    name: 'Ana',
    assistantState: options.assistantState ?? 'active',
    ...(options.lease ? {
      assistantRunId: newId(),
      assistantRunUntil: new Date(Date.now() + 60_000),
    } : {}),
  });

  const contacts: Array<typeof schema.leadContacts.$inferInsert> = [];
  if (options.phone !== false && options.email !== false) {
    contacts.push(
      {
        id: newId(), accountId: ACCOUNT, leadId, kind: 'phone', value: PHONE, isPrimary: true,
      },
      {
        id: newId(), accountId: ACCOUNT, leadId, kind: 'email', value: EMAIL, isPrimary: true,
      },
    );
  } else if (options.phone !== false) {
    contacts.push({
      id: newId(), accountId: ACCOUNT, leadId, kind: 'phone', value: PHONE, isPrimary: true,
    });
  } else if (options.email !== false) {
    contacts.push({
      id: newId(), accountId: ACCOUNT, leadId, kind: 'email', value: EMAIL, isPrimary: true,
    });
  }
  if (contacts.length > 0) await db.insert(schema.leadContacts).values(contacts);

  let twilioConnectionId: string | null = null;
  if (options.twilio !== false) {
    twilioConnectionId = newId();
    await db.insert(schema.connections).values({
      id: twilioConnectionId, accountId: ACCOUNT, source: 'twilio', name: 'WhatsApp', status: 'active',
    });
  }
  let gmailConnectionId: string | null = null;
  if (options.gmail) {
    gmailConnectionId = newId();
    await db.insert(schema.connections).values({
      id: gmailConnectionId, accountId: ACCOUNT, source: 'gmail', name: 'Inbox', status: 'active',
    });
  }
  return { leadId, twilioConnectionId, gmailConnectionId };
}

function envelope(type: EventType, data: unknown, time = new Date().toISOString()) {
  return EventEnvelope.parse({
    specversion: '1.0',
    id: newId(),
    type,
    source: `temari/accounts/${ACCOUNT}`,
    subject: 'test',
    time,
    data,
    temariactor: { type: 'system', id: 'test_runner' },
    temaricorrelation: 'cmd_test',
  });
}

function ingested(leadId: string) {
  return envelope('temari.lead.ingested.v1', { lead_id: leadId, source: 'api' });
}

function received(messageId: string, conversationId: string, leadId: string, time?: string) {
  return envelope(
    'temari.message.received.v1',
    { message_id: messageId, conversation_id: conversationId, lead_id: leadId },
    time,
  );
}

function toolStep(text: string) {
  return {
    content: [{
      type: 'tool-call' as const,
      toolCallId: 'call-reply',
      toolName: 'send_reply',
      input: JSON.stringify({ text }),
    }],
    finishReason: { unified: 'tool-calls' as const, raw: 'tool_calls' },
    usage: {
      inputTokens: { total: 12, noCache: 12, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 5, text: 5, reasoning: 0 },
    },
    warnings: [],
  };
}

function replyModel(onPrompt?: (prompt: unknown) => void, onCall?: () => void) {
  return new MockLanguageModelV4({
    modelId: MODEL_ID,
    doGenerate: async (options) => {
      onPrompt?.(options.prompt);
      onCall?.();
      return toolStep('Hola Ana');
    },
  });
}

function unusedModel() {
  return new MockLanguageModelV4({
    modelId: MODEL_ID,
    doGenerate: async () => {
      throw new Error('model must not be called');
    },
  });
}

function subscribers(db: Db, model: MockLanguageModelV4, enabled = true) {
  return createSubscribers({
    db,
    mailer: { send: async () => undefined },
    mappers: createMappers(),
    ...(enabled ? { assistant: { model, modelId: MODEL_ID } } : {}),
  });
}

async function addSimulatedConnection(db: Db): Promise<string> {
  const id = newId();
  await db.insert(schema.connections).values({
    id, accountId: ACCOUNT, source: 'simulated', name: 'Simulated chat', status: 'active',
  });
  return id;
}

async function setContact(db: Db, leadId: string, kind: 'phone' | 'email', value: string) {
  await db.delete(schema.leadContacts);
  await db.insert(schema.leadContacts).values({
    id: newId(), accountId: ACCOUNT, leadId, kind, value, isPrimary: true,
  });
}

async function addConversation(
  db: Db,
  leadId: string,
  connectionId: string,
  channel: 'whatsapp' | 'email',
  address: string,
  lastInboundAt?: Date,
): Promise<string> {
  const id = newId();
  await db.insert(schema.conversations).values({
    id,
    accountId: ACCOUNT,
    leadId,
    channel,
    connectionId,
    leadAddress: address,
    ...(lastInboundAt ? { lastInboundAt } : {}),
  });
  return id;
}

describe('assistant triggers', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
  });

  it('queues the welcome template on WhatsApp without a model call', async () => {
    const { leadId } = await seed(db, { gmail: true });
    const sub = subscribers(db, unusedModel())['temari.lead.ingested.v1']?.at(-1);

    await sub?.(ingested(leadId));

    const messages = await db.select().from(schema.messages);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      direction: 'outbound',
      templateKey: 'welcome',
      status: 'queued',
      sentBy: { type: 'assistant', id: 'assistant' },
      meta: { template_vars: { name: 'Ana' } },
    });
    expect(await db.select().from(schema.modelCalls)).toEqual([]);
    const [lead] = await db.select().from(schema.leads);
    expect(lead).toMatchObject({ stage: 'contacted', assistantRunId: null });
  });

  it('does not send a second welcome when the ingested event is redelivered', async () => {
    const { leadId } = await seed(db, { gmail: true });
    const sub = subscribers(db, unusedModel())['temari.lead.ingested.v1']?.at(-1);
    const event = ingested(leadId);

    await sub?.(event);
    await sub?.(event);

    const messages = await db.select().from(schema.messages);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      direction: 'outbound',
      templateKey: 'welcome',
      status: 'queued',
    });
    expect(await db.select().from(schema.modelCalls)).toEqual([]);
    const [lead] = await db.select().from(schema.leads);
    expect(lead).toMatchObject({ stage: 'contacted', assistantRunId: null });
  });

  it('runs the model for an email-only lead with the account locale', async () => {
    const { leadId, gmailConnectionId } = await seed(db, {
      country: 'ES', phone: false, gmail: true,
    });
    let prompt = '';
    const sub = subscribers(db, replyModel((value) => {
      prompt = JSON.stringify(value);
    }))['temari.lead.ingested.v1']?.at(-1);

    await sub?.(ingested(leadId));

    expect(prompt).toContain('España');
    const messages = await db.select().from(schema.messages);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      direction: 'outbound',
      body: 'Hola Ana',
      status: 'queued',
      sentBy: { type: 'assistant', id: 'assistant' },
    });
    const [conversation] = await db.select().from(schema.conversations);
    expect(conversation).toMatchObject({
      channel: 'email',
      connectionId: gmailConnectionId,
      leadAddress: EMAIL,
    });
    const calls = await db.select().from(schema.modelCalls);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ purpose: 'first_contact', outcome: 'ok' });
  });

  it('runs the assistant on a reserved phone via simulated even with Twilio present', async () => {
    const { leadId, twilioConnectionId } = await seed(db, { gmail: true });
    const simulatedId = await addSimulatedConnection(db);
    await setContact(db, leadId, 'phone', '+52 55 5555 5501');
    // The operator playing the lead has already replied, which opens the whatsapp window.
    const conversationId = await addConversation(
      db, leadId, simulatedId, 'whatsapp', '+525555555501', new Date(),
    );
    await db.insert(schema.messages).values({
      id: newId(), accountId: ACCOUNT, conversationId, direction: 'inbound',
      body: 'Hola', status: 'received',
      sentBy: { type: 'user', id: 'operator' },
    });
    let modelCalls = 0;
    const sub = subscribers(db, replyModel(undefined, () => {
      modelCalls += 1;
    }))['temari.lead.ingested.v1']?.at(-1);

    await sub?.(ingested(leadId));

    expect(modelCalls).toBe(1);
    const messages = await db.select().from(schema.messages);
    const outbound = messages.filter((message) => message.direction === 'outbound');
    expect(outbound).toHaveLength(1);
    expect(outbound[0]).toMatchObject({
      body: 'Hola Ana', templateKey: null,
      status: 'queued', sentBy: { type: 'assistant', id: 'assistant' },
    });
    const [conversation] = await db.select().from(schema.conversations);
    expect(conversation).toMatchObject({
      channel: 'whatsapp', connectionId: simulatedId, leadAddress: '+525555555501',
    });
    expect(conversation?.connectionId).not.toBe(twilioConnectionId);
    expect(await db.select().from(schema.modelCalls)).toMatchObject([{
      purpose: 'first_contact', outcome: 'ok',
    }]);
  });

  it('runs the assistant on a reserved email via simulated even with a mailbox present', async () => {
    const { leadId } = await seed(db, { phone: false, gmail: true });
    const simulatedId = await addSimulatedConnection(db);
    await setContact(db, leadId, 'email', 'ana@example.com');
    const sub = subscribers(db, replyModel())['temari.lead.ingested.v1']?.at(-1);

    await sub?.(ingested(leadId));

    const [conversation] = await db.select().from(schema.conversations);
    expect(conversation).toMatchObject({
      channel: 'email', connectionId: simulatedId, leadAddress: 'ana@example.com',
    });
    const messages = await db.select().from(schema.messages);
    expect(messages[0]).toMatchObject({ body: 'Hola Ana', templateKey: null });
  });

  it('keeps the welcome template for a non-reserved lead with both Twilio and simulated', async () => {
    const { leadId, twilioConnectionId } = await seed(db, { gmail: true });
    await addSimulatedConnection(db);
    const sub = subscribers(db, unusedModel())['temari.lead.ingested.v1']?.at(-1);

    await sub?.(ingested(leadId));

    const [message] = await db.select().from(schema.messages);
    expect(message).toMatchObject({ templateKey: 'welcome', status: 'queued' });
    const [conversation] = await db.select().from(schema.conversations);
    expect(conversation?.connectionId).toBe(twilioConnectionId);
    expect(await db.select().from(schema.modelCalls)).toEqual([]);
  });

  it('logs no_channel when the lead has no usable connection', async () => {
    const { leadId } = await seed(db, { email: false, twilio: false });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const sub = subscribers(db, unusedModel())['temari.lead.ingested.v1']?.at(-1);
    try {
      await sub?.(ingested(leadId));
      expect(log).toHaveBeenCalledWith(JSON.stringify({
        event: 'assistant.no_channel', lead_id: leadId,
      }));
    } finally {
      log.mockRestore();
    }

    expect(await db.select().from(schema.messages)).toEqual([]);
    expect(await db.select().from(schema.modelCalls)).toEqual([]);
  });

  it('skips a lead that already has an outbound message', async () => {
    const { leadId, twilioConnectionId } = await seed(db, { gmail: true });
    const conversationId = await addConversation(
      db, leadId, twilioConnectionId!, 'whatsapp', PHONE,
    );
    await db.insert(schema.messages).values({
      id: newId(),
      accountId: ACCOUNT,
      conversationId,
      direction: 'outbound',
      body: 'Ya escrito',
      status: 'sent',
      sentBy: { type: 'user', id: 'human' },
    });
    const sub = subscribers(db, unusedModel())['temari.lead.ingested.v1']?.at(-1);

    await sub?.(ingested(leadId));

    expect(await db.select().from(schema.messages)).toHaveLength(1);
    expect(await db.select().from(schema.modelCalls)).toEqual([]);
  });

  it('answers two quick inbound events only once', async () => {
    const { leadId, gmailConnectionId } = await seed(db, { phone: false, gmail: true });
    const conversationId = await addConversation(db, leadId, gmailConnectionId!, 'email', EMAIL);
    const firstAt = new Date(Date.now() - 60_000).toISOString();
    const secondAt = new Date(Date.now() - 30_000).toISOString();
    const inbound = [
      { id: newId(), at: firstAt, provider: 'in-1' },
      { id: newId(), at: secondAt, provider: 'in-2' },
    ];
    await db.insert(schema.messages).values(inbound.map((message) => ({
      id: message.id,
      accountId: ACCOUNT,
      conversationId,
      direction: 'inbound' as const,
      body: 'Hola',
      status: 'received' as const,
      providerMessageId: message.provider,
      sentBy: { type: 'integration' as const, id: 'mailbox' },
      createdAt: new Date(message.at),
    })));

    let modelCalls = 0;
    const sub = subscribers(db, replyModel(undefined, () => {
      modelCalls += 1;
    }))['temari.message.received.v1']?.at(-1);
    await sub?.(received(inbound[0]!.id, conversationId, leadId, firstAt));
    await sub?.(received(inbound[1]!.id, conversationId, leadId, secondAt));

    expect(modelCalls).toBe(1);
    expect(await db.select().from(schema.modelCalls)).toHaveLength(1);
    const messages = await db.select().from(schema.messages);
    expect(messages).toHaveLength(3);
    expect(messages.filter((message) => message.direction === 'outbound')).toHaveLength(1);
  });

  it('answers three quick inbound events only once', async () => {
    const { leadId, gmailConnectionId } = await seed(db, { phone: false, gmail: true });
    const conversationId = await addConversation(db, leadId, gmailConnectionId!, 'email', EMAIL);
    const inbound = [60_000, 45_000, 30_000].map((ago) => ({
      id: newId(),
      at: new Date(Date.now() - ago).toISOString(),
    }));
    await db.insert(schema.messages).values(inbound.map((message) => ({
      id: message.id,
      accountId: ACCOUNT,
      conversationId,
      direction: 'inbound' as const,
      body: 'Hola',
      status: 'received' as const,
      sentBy: { type: 'integration' as const, id: 'mailbox' },
      createdAt: new Date(message.at),
    })));

    let modelCalls = 0;
    const sub = subscribers(db, replyModel(undefined, () => {
      modelCalls += 1;
    }))['temari.message.received.v1']?.at(-1);
    for (const message of inbound) {
      await sub?.(received(message.id, conversationId, leadId, message.at));
    }

    expect(modelCalls).toBe(1);
    expect(await db.select().from(schema.modelCalls)).toHaveLength(1);
    const messages = await db.select().from(schema.messages);
    expect(messages).toHaveLength(4);
    expect(messages.filter((message) => message.direction === 'outbound')).toHaveLength(1);
  });

  it('skips a reply already answered by a human', async () => {
    const { leadId, gmailConnectionId } = await seed(db, { phone: false, gmail: true });
    const conversationId = await addConversation(db, leadId, gmailConnectionId!, 'email', EMAIL);
    const inboundAt = new Date(Date.now() - 60_000).toISOString();
    const inboundId = newId();
    await db.insert(schema.messages).values([
      {
        id: inboundId,
        accountId: ACCOUNT,
        conversationId,
        direction: 'inbound',
        body: 'Hola',
        status: 'received',
        sentBy: { type: 'integration', id: 'mailbox' },
        createdAt: new Date(inboundAt),
      },
      {
        id: newId(),
        accountId: ACCOUNT,
        conversationId,
        direction: 'outbound',
        body: 'Ya respondido',
        status: 'sent',
        sentBy: { type: 'user', id: 'human' },
        createdAt: new Date(Date.now() - 30_000),
      },
    ]);
    const sub = subscribers(db, unusedModel())['temari.message.received.v1']?.at(-1);

    await expect(sub?.(received(inboundId, conversationId, leadId, inboundAt)))
      .resolves.toBeUndefined();

    expect(await db.select().from(schema.messages)).toHaveLength(2);
    expect(await db.select().from(schema.modelCalls)).toEqual([]);
  });

  it('throws on a busy lease in the reply path so the outbox retries', async () => {
    const { leadId, gmailConnectionId } = await seed(db, {
      lease: true, phone: false, gmail: true,
    });
    const conversationId = await addConversation(db, leadId, gmailConnectionId!, 'email', EMAIL);
    const messageId = newId();
    await db.insert(schema.messages).values({
      id: messageId,
      accountId: ACCOUNT,
      conversationId,
      direction: 'inbound',
      body: 'Hola',
      status: 'received',
      sentBy: { type: 'integration', id: 'mailbox' },
    });
    const sub = subscribers(db, unusedModel())['temari.message.received.v1']?.at(-1);

    await expect(sub?.(received(messageId, conversationId, leadId)))
      .rejects.toThrow('assistant busy');

    expect(await db.select().from(schema.messages)).toHaveLength(1);
    expect(await db.select().from(schema.modelCalls)).toEqual([]);
  });

  it('does not claim the lease for a paused lead on a reply', async () => {
    const { leadId, gmailConnectionId } = await seed(db, {
      phone: false, gmail: true, assistantState: 'paused',
    });
    const conversationId = await addConversation(db, leadId, gmailConnectionId!, 'email', EMAIL);
    const messageId = newId();
    await db.insert(schema.messages).values({
      id: messageId,
      accountId: ACCOUNT,
      conversationId,
      direction: 'inbound',
      body: 'Hola',
      status: 'received',
      sentBy: { type: 'integration', id: 'mailbox' },
    });
    const sub = subscribers(db, unusedModel())['temari.message.received.v1']?.at(-1);

    await expect(sub?.(received(messageId, conversationId, leadId))).resolves.toBeUndefined();

    const [lead] = await db.select().from(schema.leads);
    expect(lead).toMatchObject({ assistantState: 'paused', assistantRunId: null });
    expect(await db.select().from(schema.modelCalls)).toEqual([]);
  });

  it('answers a newer inbound even when the event for an older message ran first', async () => {
    const { leadId, gmailConnectionId } = await seed(db, { phone: false, gmail: true });
    const conversationId = await addConversation(db, leadId, gmailConnectionId!, 'email', EMAIL);
    const firstId = newId();
    const secondId = newId();
    const firstAt = Date.now() - 60_000;
    await db.insert(schema.messages).values({
      id: firstId,
      accountId: ACCOUNT,
      conversationId,
      direction: 'inbound',
      body: 'Primera pregunta',
      status: 'received',
      sentBy: { type: 'integration', id: 'mailbox' },
      createdAt: new Date(firstAt),
    });

    let entered!: () => void;
    const enteredPromise = new Promise<void>((resolve) => { entered = resolve; });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let calls = 0;
    const model = new MockLanguageModelV4({
      modelId: MODEL_ID,
      doGenerate: async () => {
        calls += 1;
        entered();
        await gate;
        return toolStep(calls === 1 ? 'Respuesta a la primera' : 'Respuesta a la segunda');
      },
    });
    const sub = subscribers(db, model)['temari.message.received.v1']?.at(-1);

    const firstRun = sub?.(received(firstId, conversationId, leadId));
    await enteredPromise;
    await db.insert(schema.messages).values({
      id: secondId,
      accountId: ACCOUNT,
      conversationId,
      direction: 'inbound',
      body: 'Segunda pregunta',
      status: 'received',
      sentBy: { type: 'integration', id: 'mailbox' },
      createdAt: new Date(firstAt + 30_000),
    });
    release();
    await firstRun;
    await sub?.(received(secondId, conversationId, leadId));

    expect(calls).toBe(2);
    expect(await db.select().from(schema.modelCalls)).toHaveLength(2);
    const outbound = (await db.select().from(schema.messages))
      .filter((message) => message.direction === 'outbound');
    expect(outbound).toHaveLength(2);
    expect(outbound.map((message) => message.meta))
      .toEqual([
        { reply_to_message_id: firstId },
        { reply_to_message_id: secondId },
      ]);
  });

  it('returns without throwing on expected skips', async () => {
    const { leadId } = await seed(db, { assistantState: 'paused' });
    const firstContact = subscribers(db, unusedModel())['temari.lead.ingested.v1']?.at(-1);
    await expect(firstContact?.(ingested(leadId))).resolves.toBeUndefined();

    const reply = subscribers(db, unusedModel())['temari.message.received.v1']?.at(-1);
    await expect(reply?.(received(newId(), newId(), leadId))).resolves.toBeUndefined();

    expect(await db.select().from(schema.messages)).toEqual([]);
    expect(await db.select().from(schema.modelCalls)).toEqual([]);
  });

  it('throws on a busy lease so the outbox retries', async () => {
    const { leadId } = await seed(db, { lease: true });
    const [before] = await db.select().from(schema.leads);
    const sub = subscribers(db, unusedModel())['temari.lead.ingested.v1']?.at(-1);

    await expect(sub?.(ingested(leadId))).rejects.toThrow('assistant busy');

    expect(await db.select().from(schema.messages)).toEqual([]);
    const [after] = await db.select().from(schema.leads);
    expect(after).toMatchObject({
      assistantRunId: before?.assistantRunId,
      assistantRunUntil: before?.assistantRunUntil,
    });
  });

  it('registers no assistant subscribers when config is missing', () => {
    const without = subscribers(db, unusedModel(), false);
    const withAssistant = subscribers(db, unusedModel());

    // Fan-out stays; only the assistant handler is absent.
    for (const type of ['temari.lead.ingested.v1', 'temari.message.received.v1'] as const) {
      expect(without[type]).toHaveLength(1);
      expect(withAssistant[type]?.length).toBe((without[type]?.length ?? 0) + 1);
    }
    // Twilio and the simulated sender are both registered at all times.
    expect(without['temari.message.outbound_requested.v1']).toHaveLength(2);
  });

  it('leaves a new lead unconverted when message.send is refused', async () => {
    const { leadId, twilioConnectionId } = await seed(db);

    await expect(executeCommand(db, 'message.send', {
      lead_id: leadId,
      channel: 'whatsapp',
      connection_id: twilioConnectionId!,
      body: 'Hola',
    }, {
      accountId: ACCOUNT,
      actor: { type: 'assistant', id: 'assistant' },
      correlationId: 'refused-send',
      scopes: ['leads:write'],
    })).rejects.toMatchObject({ code: 'send_blocked', message: 'template_required' });

    expect(await db.select().from(schema.messages)).toEqual([]);
    const [lead] = await db.select().from(schema.leads);
    expect(lead).toMatchObject({ stage: 'new' });
  });
});
