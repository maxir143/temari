import { EventEnvelope } from '@temari/contracts';
import { newId, type Db } from '@temari/core';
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

function firstContact(db: Db) {
  return createAssistantSubscribers({ db, model: firstContactModel(), modelId: 'mock-model' })
    ['temari.lead.ingested.v1']?.[0];
}

type Seed = { leadId: string; conversationId: string; messageId: string };

async function seed(db: Db, options: { assistantState?: string } = {}): Promise<Seed> {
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
    const leadId = await seedNewLead(db);
    const subscriber = firstContact(db);
    const event = ingested(leadId);
    await subscriber?.(event);
    await subscriber?.(event);

    const stored = await db.select().from(schema.messages);
    expect(stored.filter((message) => message.direction === 'outbound')).toHaveLength(1);
  });
});
