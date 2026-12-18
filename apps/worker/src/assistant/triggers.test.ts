import { DEFAULT_ASSISTANT_KNOBS, EventEnvelope } from '@temari/contracts';
import { executeCommand, newId, type Db } from '@temari/core';
import { eq } from 'drizzle-orm';
import { schema } from '@temari/core/testing';;
import { createTestDb } from '@temari/core/testing';
import { MockLanguageModelV4 } from 'ai/test';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMappers } from '../mappers.ts';
import { createSubscribers } from '../subscribers.ts';
import { createAssistantSubscribers } from './triggers.ts';

const ACCOUNT = '018f0000-0000-7000-8000-00000000000a';
const PHONE = '+525512345678';

function received(leadId: string, conversationId: string, messageId: string): EventEnvelope {
  return EventEnvelope.parse({
    specversion: '1.0',
    id: newId(),
    type: 'temari.message.received.v1',
    source: `temari/accounts/${ACCOUNT}`,
    subject: `lead/${leadId}`,
    time: new Date().toISOString(),
    data: { lead_id: leadId, conversation_id: conversationId, message_id: messageId },
    temariactor: { type: 'system', id: 'test_runner' },
    temaricorrelation: 'cmd_test',
  });
}

function ingested(leadId: string, source = 'api'): EventEnvelope {
  return EventEnvelope.parse({
    specversion: '1.0',
    id: newId(),
    type: 'temari.lead.ingested.v1',
    source: `temari/accounts/${ACCOUNT}`,
    subject: `lead/${leadId}`,
    time: new Date().toISOString(),
    data: { lead_id: leadId, source },
    temariactor: { type: 'system', id: 'test_runner' },
    temaricorrelation: 'cmd_test',
  });
}

function dueEvent(
  leadId: string,
  options: {
    purpose?: 'first_contact' | 'follow_up';
    step?: number;
    silenceFrom?: string;
    afterMessageId?: string;
  } = {},
): EventEnvelope {
  return EventEnvelope.parse({
    specversion: '1.0',
    id: newId(),
    type: 'temari.assistant.due.v1',
    source: `temari/accounts/${ACCOUNT}`,
    subject: `lead/${leadId}`,
    time: new Date().toISOString(),
    data: {
      lead_id: leadId,
      purpose: options.purpose ?? 'first_contact',
      step: options.step ?? 0,
      ...(options.silenceFrom === undefined ? {} : { silence_from: options.silenceFrom }),
      ...(options.afterMessageId === undefined ? {} : { after_message_id: options.afterMessageId }),
    },
    temariactor: { type: 'system', id: 'test_runner' },
    temaricorrelation: 'cmd_test',
  });
}

const TEN_AM_MX = () => new Date('2026-12-17T16:00:00.000Z');

async function seedNewLead(db: Db, options: { assistantState?: string } = {}): Promise<string> {
  await db.insert(schema.accounts).values({
    id: ACCOUNT, name: 'Test broker', country: 'MX', timezone: 'America/Mexico_City',
  });
  const leadId = newId();
  await db.insert(schema.leads).values({
    id: leadId, accountId: ACCOUNT, name: 'Ana',
    assistantState: options.assistantState ?? 'active',
  });
  await db.insert(schema.leadContacts).values({
    id: newId(), accountId: ACCOUNT, leadId, kind: 'phone', value: PHONE, isPrimary: true,
  });
  return leadId;
}

function firstContactModel() {
  return new MockLanguageModelV4({
    modelId: 'mock-model',
    doGenerate: async () => ({
      content: [{ type: 'text' as const, text: 'Hola, ¿en qué zona buscas?' }],
      finishReason: { unified: 'stop' as const, raw: 'stop' },
      usage: {
        inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 6, text: 6, reasoning: 0 },
      },
      warnings: [],
    }),
  });
}

function firstContact(db: Db, now: () => Date = TEN_AM_MX) {
  return createAssistantSubscribers({
    db, model: firstContactModel(), modelId: 'mock-model', now,
  })['temari.lead.ingested.v1']?.[0];
}

function dueSubscriber(db: Db, now: () => Date, model = firstContactModel()) {
  return createAssistantSubscribers({
    db, model, modelId: 'mock-model', now,
  })['temari.assistant.due.v1']?.[0];
}

function messageSubscriber(db: Db, now: () => Date) {
  return createAssistantSubscribers({
    db, model: firstContactModel(), modelId: 'mock-model', now,
  })['temari.message.received.v1']?.[0];
}

async function pinFollowUp(config: 'off' | 'gentle' | 'standard', db: Db, conversationId: string) {
  const ctx = {
    accountId: ACCOUNT,
    actor: { type: 'api_key' as const, id: 'test' },
    scopes: ['connections:write' as const],
    correlationId: 'pin_follow_up',
  };
  const created = await executeCommand(db, 'assistant_config.create', {
    knobs: { ...DEFAULT_ASSISTANT_KNOBS, follow_up: config },
  }, ctx) as { config_id: string };
  await executeCommand(db, 'conversation.assistant_repin', {
    conversation_id: conversationId,
    config_id: created.config_id,
  }, ctx);
}

const SILENCE_FROM = '2026-12-17T16:00:00.000Z';

async function seedAwaitingFollowUp(
  db: Db,
  config: 'off' | 'gentle' | 'standard' = 'standard',
): Promise<Seed & { replyId: string }> {
  const seeded = await seed(db, { messageCreatedAt: new Date('2026-12-17T15:00:00.000Z') });
  const replyId = newId();
  await db.insert(schema.messages).values({
    id: replyId,
    accountId: ACCOUNT,
    conversationId: seeded.conversationId,
    direction: 'outbound',
    body: 'Hola, ¿en qué zona buscas?',
    status: 'sent',
    sentBy: { type: 'assistant', id: 'assistant' },
    createdAt: new Date(SILENCE_FROM),
  });
  if (config !== 'standard') await pinFollowUp(config, db, seeded.conversationId);
  return { ...seeded, replyId };
}

function dueRows(db: Db) {
  return db.select().from(schema.outbox).then((rows) =>
    rows.filter((row) => row.type === 'temari.assistant.due.v1'));
}

type Seed = { leadId: string; conversationId: string; messageId: string };

async function seed(
  db: Db,
  options: { assistantState?: string; messageCreatedAt?: Date } = {},
): Promise<Seed> {
  await db.insert(schema.accounts).values({
    id: ACCOUNT, name: 'Test broker', country: 'MX', timezone: 'America/Mexico_City',
  });
  const leadId = newId();
  await db.insert(schema.leads).values({
    id: leadId, accountId: ACCOUNT, name: 'Ana',
    assistantState: options.assistantState ?? 'active',
  });
  await db.insert(schema.leadContacts).values({
    id: newId(), accountId: ACCOUNT, leadId, kind: 'phone', value: PHONE, isPrimary: true,
  });
  const conversationId = newId();
  await db.insert(schema.conversations).values({
    id: conversationId, accountId: ACCOUNT, leadId, channel: 'internal',
    lastInboundAt: new Date(),
  });
  const messageId = newId();
  await db.insert(schema.messages).values({
    id: messageId, accountId: ACCOUNT, conversationId, direction: 'inbound',
    body: 'Hola, me interesa un departamento', status: 'received',
    sentBy: { type: 'system', id: 'lead' },
    ...(options.messageCreatedAt ? { createdAt: options.messageCreatedAt } : {}),
  });
  return { leadId, conversationId, messageId };
}

function subscribers(db: Db, withAssistant = true) {
  const model = new MockLanguageModelV4({
    modelId: 'mock-model',
    doGenerate: async () => ({
      content: [{ type: 'text' as const, text: 'Hola, ¿en qué zona buscas?' }],
      finishReason: { unified: 'stop' as const, raw: 'stop' },
      usage: {
        inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 6, text: 6, reasoning: 0 },
      },
      warnings: [],
    }),
  });
  return createSubscribers({
    db,
    mailer: { send: vi.fn() },
    mappers: createMappers(),
    ...(withAssistant ? { assistant: { model, modelId: 'mock-model' } } : {}),
  });
}

describe('assistant triggers', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
  });

  it('answers on the owned conversation when a lead writes in', async () => {
    const seeded = await seed(db);
    await subscribers(db)['temari.message.received.v1']?.at(-1)?.(received(
      seeded.leadId, seeded.conversationId, seeded.messageId,
    ));

    const stored = await db.select().from(schema.messages);
    const reply = stored.find((message) => message.direction === 'outbound');
    expect(reply).toMatchObject({
      body: 'Hola, ¿en qué zona buscas?',
      status: 'sent',
      conversationId: seeded.conversationId,
    });
    expect((await db.select().from(schema.leads))[0]?.stage).toBe('contacted');
  });

  it('logs model_unavailable when the account has no chat model', async () => {
    const seeded = await seed(db);
    const unresolved = createSubscribers({
      db,
      mailer: { send: vi.fn() },
      mappers: createMappers(),
      assistant: { modelFor: async () => null },
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      await unresolved['temari.message.received.v1']?.at(-1)?.(received(
        seeded.leadId, seeded.conversationId, seeded.messageId,
      ));
      expect(log).toHaveBeenCalledWith(JSON.stringify({
        event: 'assistant_model_unavailable', lead_id: seeded.leadId,
      }));
    } finally {
      log.mockRestore();
    }

    expect(await db.select().from(schema.messages)).toHaveLength(1);
    expect(await db.select().from(schema.modelCalls)).toEqual([]);
  });

  it.each(['handoff', 'paused', 'opted_out'])('stays silent for a %s lead', async (state) => {
    const seeded = await seed(db, { assistantState: state });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      await subscribers(db)['temari.message.received.v1']?.at(-1)?.(received(
        seeded.leadId, seeded.conversationId, seeded.messageId,
      ));
      expect(log).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }

    expect(await db.select().from(schema.messages)).toHaveLength(1);
  });

  it('registers the assistant handler only when it is configured', () => {
    const without = subscribers(db, false);
    const withAssistant = subscribers(db);

    // Webhook fan-out stays; only the assistant handler is absent.
    expect(without['temari.message.received.v1']).toHaveLength(1);
    expect(withAssistant['temari.message.received.v1']).toHaveLength(2);
  });

  it('makes first contact on the owned conversation when an api lead is ingested', async () => {
    vi.setSystemTime(TEN_AM_MX());
    try {
      const leadId = await seedNewLead(db);
      await firstContact(db)?.(ingested(leadId));

      const conversations = await db.select().from(schema.conversations);
      const stored = await db.select().from(schema.messages);
      expect(conversations).toHaveLength(1);
      expect(conversations[0]).toMatchObject({ leadId, channel: 'internal' });
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({
        body: 'Hola, ¿en qué zona buscas?',
        direction: 'outbound',
        status: 'sent',
        conversationId: conversations[0]!.id,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not make first contact for a csv lead', async () => {
    const leadId = await seedNewLead(db);
    await firstContact(db)?.(ingested(leadId, 'csv'));

    expect(await db.select().from(schema.messages)).toEqual([]);
    expect(await db.select().from(schema.modelCalls)).toEqual([]);
  });

  it('does not make first contact for a lead whose assistant is not active', async () => {
    const leadId = await seedNewLead(db, { assistantState: 'handoff' });
    await firstContact(db)?.(ingested(leadId));

    expect(await db.select().from(schema.messages)).toEqual([]);
    expect(await db.select().from(schema.modelCalls)).toEqual([]);
  });

  it('skips first contact without throwing when the account has no chat model', async () => {
    const leadId = await seedNewLead(db);
    const subscriber = createAssistantSubscribers({ db, modelFor: async () => null })
      ['temari.lead.ingested.v1']?.[0];
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      await expect(subscriber?.(ingested(leadId))).resolves.toBeUndefined();
    } finally {
      log.mockRestore();
    }

    expect(await db.select().from(schema.messages)).toEqual([]);
    expect(await db.select().from(schema.modelCalls)).toEqual([]);
  });

  it('produces only one first message when the ingested event is delivered twice', async () => {
    vi.setSystemTime(TEN_AM_MX());
    try {
      const leadId = await seedNewLead(db);
      const subscriber = firstContact(db);
      const event = ingested(leadId);
      await subscriber?.(event);
      await subscriber?.(event);

      const stored = await db.select().from(schema.messages);
      expect(stored.filter((message) => message.direction === 'outbound')).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('defers first contact ingested at 23:00 local until 09:00 next day', async () => {
    const leadId = await seedNewLead(db);
    const at2300 = () => new Date('2026-12-18T05:00:00.000Z');
    await firstContact(db, at2300)?.(ingested(leadId));

    expect(await db.select().from(schema.messages)).toEqual([]);
    const dueRows = (await db.select().from(schema.outbox))
      .filter((row) => row.type === 'temari.assistant.due.v1');
    expect(dueRows).toHaveLength(1);
    expect(dueRows[0]).toMatchObject({
      type: 'temari.assistant.due.v1',
      accountId: ACCOUNT,
      subject: `lead/${leadId}`,
    });
    expect(dueRows[0]!.availableAt.toISOString()).toBe('2026-12-18T15:00:00.000Z');
    expect(dueRows[0]!.envelope.data).toMatchObject({
      lead_id: leadId,
      purpose: 'first_contact',
      step: 0,
    });
  });

  it('sends first contact at 10:00 local as before', async () => {
    vi.setSystemTime(TEN_AM_MX());
    try {
      const leadId = await seedNewLead(db);
      await firstContact(db, TEN_AM_MX)?.(ingested(leadId));

      const stored = await db.select().from(schema.messages);
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({
        body: 'Hola, ¿en qué zona buscas?',
        direction: 'outbound',
        status: 'sent',
      });
      const due = await dueRows(db);
      expect(due).toHaveLength(1);
      expect(due[0]!.availableAt.toISOString()).toBe('2026-12-18T16:00:00.000Z');
      expect(due[0]!.envelope.data).toMatchObject({
        lead_id: leadId,
        purpose: 'follow_up',
        step: 0,
        silence_from: '2026-12-17T16:00:00.000Z',
        after_message_id: stored[0]!.id,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('runs first contact when the due event fires at 09:00 local', async () => {
    vi.setSystemTime(TEN_AM_MX());
    try {
      const leadId = await seedNewLead(db);
      const at0900 = () => new Date('2026-12-18T15:00:00.000Z');
      await dueSubscriber(db, at0900)?.(dueEvent(leadId));

      const stored = await db.select().from(schema.messages);
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({
        body: 'Hola, ¿en qué zona buscas?',
        direction: 'outbound',
        status: 'sent',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('reschedules a due event that fires at 22:00 local without messaging', async () => {
    const leadId = await seedNewLead(db);
    const at2200 = () => new Date('2026-12-18T04:00:00.000Z');
    await dueSubscriber(db, at2200)?.(dueEvent(leadId));

    expect(await db.select().from(schema.messages)).toEqual([]);
    const rows = await dueRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.availableAt.toISOString()).toBe('2026-12-18T15:00:00.000Z');
  });

  it('schedules follow-up step 0 at +24h with the reply id after a 10:00 reply', async () => {
    const seeded = await seed(db);
    await messageSubscriber(db, TEN_AM_MX)?.(received(
      seeded.leadId, seeded.conversationId, seeded.messageId,
    ));

    const stored = await db.select().from(schema.messages);
    const reply = stored.find((message) => message.direction === 'outbound');
    const rows = await dueRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.availableAt.toISOString()).toBe('2026-12-18T16:00:00.000Z');
    expect(rows[0]!.envelope.data).toMatchObject({
      lead_id: seeded.leadId,
      purpose: 'follow_up',
      step: 0,
      silence_from: '2026-12-17T16:00:00.000Z',
      after_message_id: reply!.id,
    });
  });

  it('keeps a 20:30 reply inside the window', async () => {
    const evening = await seed(db);
    const at2030 = () => new Date('2026-12-18T02:30:00.000Z');
    await messageSubscriber(db, at2030)?.(received(
      evening.leadId, evening.conversationId, evening.messageId,
    ));
    expect((await dueRows(db))[0]!.availableAt.toISOString()).toBe('2026-12-19T02:30:00.000Z');
  });

  it('snaps a raw 22:00 follow-up time to next-day 09:00 local', async () => {
    const seeded = await seed(db);
    const at2200 = () => new Date('2026-12-18T04:00:00.000Z');
    await messageSubscriber(db, at2200)?.(received(
      seeded.leadId, seeded.conversationId, seeded.messageId,
    ));
    const rows = await dueRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.availableAt.toISOString()).toBe('2026-12-19T15:00:00.000Z');
  });

  it('runs a due follow-up, logs reply.v7 and schedules step 1 with the new message id', async () => {
    vi.setSystemTime(TEN_AM_MX());
    try {
      const seeded = await seedAwaitingFollowUp(db);
      let system = '';
      const model = new MockLanguageModelV4({
        modelId: 'mock-model',
        doGenerate: async (options) => {
          system = JSON.stringify((options.prompt as Array<{ role: string; content: unknown }>)
            .filter((message) => message.role === 'system'));
          return {
            content: [{ type: 'text' as const, text: '¿Sigue en pie tu búsqueda de departamento?' }],
            finishReason: { unified: 'stop' as const, raw: 'stop' },
            usage: {
              inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 6, text: 6, reasoning: 0 },
            },
            warnings: [],
          };
        },
      });
      const atDay1 = () => new Date('2026-12-18T16:00:00.000Z');
      await dueSubscriber(db, atDay1, model)?.(dueEvent(seeded.leadId, {
        purpose: 'follow_up', step: 0, silenceFrom: SILENCE_FROM, afterMessageId: seeded.replyId,
      }));

      const stored = await db.select().from(schema.messages);
      const followUp = stored.find((message) =>
        message.direction === 'outbound' && message.id !== seeded.replyId);
      expect(followUp).toMatchObject({
        body: '¿Sigue en pie tu búsqueda de departamento?', status: 'sent',
      });
      expect(system).toContain('Este turno es un seguimiento: el lead no respondió tu último mensaje.');
      const [call] = await db.select().from(schema.modelCalls);
      expect(call).toMatchObject({
        purpose: 'follow_up', promptVersion: 'reply.v7', outcome: 'ok',
      });
      const rows = await dueRows(db);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.availableAt.toISOString()).toBe('2026-12-20T16:00:00.000Z');
      expect(rows[0]!.envelope.data).toMatchObject({
        purpose: 'follow_up',
        step: 1,
        silence_from: SILENCE_FROM,
        after_message_id: followUp!.id,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips a due follow-up when the lead wrote after the assistant message', async () => {
    const seeded = await seedAwaitingFollowUp(db);
    await db.insert(schema.messages).values({
      id: newId(), accountId: ACCOUNT, conversationId: seeded.conversationId,
      direction: 'inbound', body: 'Sigo interesado', status: 'received',
      sentBy: { type: 'system', id: 'lead' },
      createdAt: new Date('2026-12-18T15:00:00.000Z'),
    });
    const atDay1 = () => new Date('2026-12-18T16:00:00.000Z');
    await dueSubscriber(db, atDay1)?.(dueEvent(seeded.leadId, {
      purpose: 'follow_up', step: 0, silenceFrom: SILENCE_FROM, afterMessageId: seeded.replyId,
    }));

    expect(await db.select().from(schema.modelCalls)).toEqual([]);
    expect((await db.select().from(schema.messages))
      .filter((message) => message.direction === 'outbound')).toHaveLength(1);
    expect(await dueRows(db)).toEqual([]);
  });

  it('skips a due follow-up after a human reply', async () => {
    const seeded = await seedAwaitingFollowUp(db);
    await db.insert(schema.messages).values({
      id: newId(), accountId: ACCOUNT, conversationId: seeded.conversationId,
      direction: 'outbound', body: 'Yo le escribo', status: 'sent',
      sentBy: { type: 'user', id: 'agent' },
      createdAt: new Date('2026-12-18T15:00:00.000Z'),
    });
    const atDay1 = () => new Date('2026-12-18T16:00:00.000Z');
    await dueSubscriber(db, atDay1)?.(dueEvent(seeded.leadId, {
      purpose: 'follow_up', step: 0, silenceFrom: SILENCE_FROM, afterMessageId: seeded.replyId,
    }));

    expect(await db.select().from(schema.modelCalls)).toEqual([]);
    expect((await db.select().from(schema.messages))
      .filter((message) => message.direction === 'outbound')).toHaveLength(2);
    expect(await dueRows(db)).toEqual([]);
  });

  it('hands off with reason no reply at the handoff step when still silent', async () => {
    const seeded = await seedAwaitingFollowUp(db);
    const atDay10 = () => new Date('2026-12-27T16:00:00.000Z');
    await dueSubscriber(db, atDay10)?.(dueEvent(seeded.leadId, {
      purpose: 'follow_up', step: 3, silenceFrom: SILENCE_FROM, afterMessageId: seeded.replyId,
    }));

    const handoff = (await db.select().from(schema.outbox))
      .find((row) => row.type === 'temari.lead.handed_off.v1');
    expect(handoff?.envelope.data).toMatchObject({ reason: 'no reply' });
    const [lead] = await db.select().from(schema.leads);
    expect(lead?.assistantState).toBe('handoff');
  });

  it('hands off at the final step with no chat model configured', async () => {
    const seeded = await seedAwaitingFollowUp(db);
    const atDay10 = () => new Date('2026-12-27T16:00:00.000Z');
    const subscriber = createAssistantSubscribers({ db, modelFor: async () => null, now: atDay10 })
      ['temari.assistant.due.v1']?.[0];
    await subscriber?.(dueEvent(seeded.leadId, {
      purpose: 'follow_up', step: 3, silenceFrom: SILENCE_FROM, afterMessageId: seeded.replyId,
    }));

    const handoff = (await db.select().from(schema.outbox))
      .find((row) => row.type === 'temari.lead.handed_off.v1');
    expect(handoff?.envelope.data).toMatchObject({ reason: 'no reply' });
    const [lead] = await db.select().from(schema.leads);
    expect(lead?.assistantState).toBe('handoff');
    expect(await db.select().from(schema.modelCalls)).toEqual([]);
  });

  it('does not hand off at the handoff step when the chain is stale', async () => {
    const seeded = await seedAwaitingFollowUp(db);
    await db.insert(schema.messages).values({
      id: newId(), accountId: ACCOUNT, conversationId: seeded.conversationId,
      direction: 'inbound', body: 'Ya no gracias', status: 'received',
      sentBy: { type: 'system', id: 'lead' },
      createdAt: new Date('2026-12-20T15:00:00.000Z'),
    });
    const atDay10 = () => new Date('2026-12-27T16:00:00.000Z');
    await dueSubscriber(db, atDay10)?.(dueEvent(seeded.leadId, {
      purpose: 'follow_up', step: 3, silenceFrom: SILENCE_FROM, afterMessageId: seeded.replyId,
    }));

    expect((await db.select().from(schema.outbox))
      .filter((row) => row.type === 'temari.lead.handed_off.v1')).toEqual([]);
    const [lead] = await db.select().from(schema.leads);
    expect(lead?.assistantState).toBe('active');
  });

  it('schedules nothing when the follow_up knob is off', async () => {
    const seeded = await seed(db);
    await pinFollowUp('off', db, seeded.conversationId);
    await messageSubscriber(db, TEN_AM_MX)?.(received(
      seeded.leadId, seeded.conversationId, seeded.messageId,
    ));

    expect((await db.select().from(schema.messages))
      .filter((message) => message.direction === 'outbound')).toHaveLength(1);
    expect(await dueRows(db)).toEqual([]);
  });

  it('recovers the stored reply as the chain anchor on a retry', async () => {
    const seeded = await seed(db);
    const replyId = newId();
    await db.insert(schema.messages).values({
      id: replyId,
      accountId: ACCOUNT,
      conversationId: seeded.conversationId,
      direction: 'outbound',
      body: 'Hola, ¿en qué zona buscas?',
      status: 'sent',
      sentBy: { type: 'assistant', id: 'assistant' },
      meta: { reply_to_message_id: seeded.messageId },
      createdAt: new Date(),
    });
    await messageSubscriber(db, TEN_AM_MX)?.(received(
      seeded.leadId, seeded.conversationId, seeded.messageId,
    ));

    const outbound = (await db.select().from(schema.messages))
      .filter((message) => message.direction === 'outbound');
    expect(outbound).toHaveLength(1);
    expect(await db.select().from(schema.modelCalls)).toEqual([]);
    const rows = await dueRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.envelope.data).toMatchObject({
      purpose: 'follow_up',
      step: 0,
      after_message_id: replyId,
    });
  });

  it('does not hand off early when the preset changes under a queued step', async () => {
    const seeded = await seedAwaitingFollowUp(db, 'standard');
    await pinFollowUp('gentle', db, seeded.conversationId);
    const atDay7 = () => new Date('2026-12-24T16:00:00.000Z');
    vi.setSystemTime(atDay7());
    try {
      await dueSubscriber(db, atDay7)?.(dueEvent(seeded.leadId, {
        purpose: 'follow_up', step: 2, silenceFrom: SILENCE_FROM, afterMessageId: seeded.replyId,
      }));

      expect((await db.select().from(schema.outbox))
        .filter((row) => row.type === 'temari.lead.handed_off.v1')).toEqual([]);
      const stored = await db.select().from(schema.messages);
      const followUp = stored.find((message) =>
        message.direction === 'outbound' && message.id !== seeded.replyId);
      expect(followUp).toMatchObject({ status: 'sent' });
      const rows = await dueRows(db);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.availableAt.toISOString()).toBe('2026-12-27T16:00:00.000Z');
      expect(rows[0]!.envelope.data).toMatchObject({
        step: 2,
        silence_from: SILENCE_FROM,
        after_message_id: followUp!.id,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('advances a follow-up chain without a model so the final handoff still happens', async () => {
    const seeded = await seedAwaitingFollowUp(db);
    const subscriber = createAssistantSubscribers({
      db, modelFor: async () => null, now: TEN_AM_MX,
    })['temari.assistant.due.v1']?.[0];
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      await subscriber?.(dueEvent(seeded.leadId, {
        purpose: 'follow_up', step: 0, silenceFrom: SILENCE_FROM, afterMessageId: seeded.replyId,
      }));
    } finally {
      log.mockRestore();
    }

    expect(await db.select().from(schema.modelCalls)).toEqual([]);
    expect((await db.select().from(schema.messages))
      .filter((message) => message.direction === 'outbound')).toHaveLength(1);
    const rows = await dueRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.availableAt.toISOString()).toBe('2026-12-20T16:00:00.000Z');
    expect(rows[0]!.envelope.data).toMatchObject({
      step: 1,
      silence_from: SILENCE_FROM,
      after_message_id: seeded.replyId,
    });
  });

  it('keeps the chain going when the anchor delivery failed', async () => {
    const seeded = await seedAwaitingFollowUp(db);
    await db.update(schema.messages).set({ status: 'failed' })
      .where(eq(schema.messages.id, seeded.replyId));
    const atDay1 = () => new Date('2026-12-18T16:00:00.000Z');
    vi.setSystemTime(atDay1());
    try {
      await dueSubscriber(db, atDay1)?.(dueEvent(seeded.leadId, {
        purpose: 'follow_up', step: 0, silenceFrom: SILENCE_FROM, afterMessageId: seeded.replyId,
      }));

      const outbound = (await db.select().from(schema.messages))
        .filter((message) => message.direction === 'outbound');
      expect(outbound).toHaveLength(2);
      expect(outbound.some((message) => message.id === seeded.replyId && message.status === 'failed'))
        .toBe(true);
      const rows = await dueRows(db);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.envelope.data).toMatchObject({ step: 1 });
    } finally {
      vi.useRealTimers();
    }
  });
});
