import { DEFAULT_ASSISTANT_KNOBS, EventEnvelope, type AssistantKnobs } from '@temari/contracts';
import { createDefaultHandlers, executeCommand, newId, type Db } from '@temari/core';
import { eq } from 'drizzle-orm';
import { schema } from '@temari/core/testing';;
import { createTestDb } from '@temari/core/testing';
import { Experimental_DecisionMockModelV4, MockLanguageModelV4 } from 'ai/test';
import { beforeEach, describe, expect, it, vi } from 'vitest';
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
    data: {
      lead_id: leadId,
      conversation_id: conversationId,
      message_id: messageId,
      attachments: [],
      ref_source: null,
      ref_id: null,
    },
    temariactor: { type: 'system', id: 'test_runner' },
    temaricorrelation: 'cmd_test',
  });
}

function ingested(leadId: string, source = 'api', firstContact?: boolean): EventEnvelope {
  return EventEnvelope.parse({
    specversion: '1.0',
    id: newId(),
    type: 'temari.lead.ingested.v1',
    source: `temari/accounts/${ACCOUNT}`,
    subject: `lead/${leadId}`,
    time: new Date().toISOString(),
    data: {
      lead_id: leadId,
      source,
      ref_source: null,
      ref_id: null,
      ...(firstContact === undefined ? {} : { first_contact: firstContact }),
    },
    temariactor: { type: 'system', id: 'test_runner' },
    temaricorrelation: 'cmd_test',
  });
}

function dueEvent(
  leadId: string,
  options: {
    purpose?: 'first_contact' | 'follow_up' | 'visit_reminder' | 'rebook';
    step?: number;
    activityId?: string;
    silenceFrom?: string;
    afterMessageId?: string;
    firstContact?: boolean;
    startsAt?: string;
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
      ...(options.activityId === undefined ? {} : { activity_id: options.activityId }),
      ...(options.silenceFrom === undefined ? {} : { silence_from: options.silenceFrom }),
      ...(options.afterMessageId === undefined ? {} : { after_message_id: options.afterMessageId }),
      ...(options.firstContact === undefined ? {} : { first_contact: options.firstContact }),
      ...(options.startsAt === undefined ? {} : { starts_at: options.startsAt }),
    },
    temariactor: { type: 'system', id: 'test_runner' },
    temaricorrelation: 'cmd_test',
  });
}

const TEN_AM_MX = () => new Date('2026-12-17T16:00:00.000Z');

async function seedNewLead(
  db: Db,
  options: { assistantState?: string; firstContact?: 'auto' | 'off'; playbook?: string } = {},
): Promise<string> {
  await db.insert(schema.accounts).values({
    id: ACCOUNT, email: 'test-broker@example.test', name: 'Test broker',
    country: 'MX', timezone: 'America/Mexico_City',
    ...(options.firstContact === undefined ? {} : { firstContact: options.firstContact }),
  });
  const leadId = newId();
  await db.insert(schema.leads).values({
    id: leadId, accountId: ACCOUNT, name: 'Ana',
    assistantState: options.assistantState ?? 'active',
    playbook: options.playbook ?? null,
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


/** Shared setup: wrap a test clock and sleep together so a hold never sleeps for real. */
function injectedClock(now: () => Date) {
  let current = now().getTime();
  return {
    now: () => new Date(current),
    sleep: async (ms: number, signal?: AbortSignal) => {
      if (signal?.aborted) return;
      current += ms;
    },
  };
}

function assistantSubscribers<T extends Parameters<typeof createAssistantSubscribers>[0]>(
  deps: Omit<T, 'now' | 'sleep'> & { now?: () => Date },
) {
  const clock = injectedClock(deps.now ?? (() => new Date()));
  return createAssistantSubscribers({ ...deps, now: clock.now, sleep: clock.sleep } as T);
}

function firstContact(db: Db, now: () => Date = TEN_AM_MX) {
  return assistantSubscribers({
    db, model: firstContactModel(), modelId: 'mock-model', now,
  })['temari.lead.ingested.v1']?.[0];
}

function dueSubscriber(db: Db, now: () => Date, model = firstContactModel()) {
  return assistantSubscribers({
    db, model, modelId: 'mock-model', now,
  })['temari.assistant.due.v1']?.[0];
}

function messageSubscriber(db: Db, now: () => Date) {
  return assistantSubscribers({
    db, model: firstContactModel(), modelId: 'mock-model', now,
  })['temari.message.received.v1']?.at(-1);
}

async function pinKnobs(db: Db, conversationId: string, knobs: Partial<AssistantKnobs>) {
  const ctx = {
    accountId: ACCOUNT,
    actor: { type: 'api_key' as const, id: 'test' },
    scopes: ['connections:write' as const],
    correlationId: 'pin_knobs',
  };
  const created = await executeCommand(db, 'assistant_config.create', {
    knobs: { ...DEFAULT_ASSISTANT_KNOBS, ...knobs },
  }, ctx) as { config_id: string };
  await executeCommand(db, 'conversation.assistant_repin', {
    conversation_id: conversationId,
    config_id: created.config_id,
  }, ctx);
}

async function pinFollowUp(config: 'off' | 'gentle' | 'standard', db: Db, conversationId: string) {
  await pinKnobs(db, conversationId, { follow_up: config });
}

/** The gate the tests pin explicitly: the old 21:00-09:00 window, since no gate is the default. */
const OLD_DEFAULT_GATE = { start: '21:00', end: '09:00' };

/** A new lead has no conversation yet; a bare one carries the gate. */
async function pinOldGate(db: Db, leadId: string) {
  const conversationId = newId();
  await db.insert(schema.conversations).values({ id: conversationId, accountId: ACCOUNT, leadId, channel: 'chat' });
  await pinKnobs(db, conversationId, { quiet_hours: OLD_DEFAULT_GATE });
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
    id: ACCOUNT, email: 'test-broker@example.test', name: 'Test broker',
    country: 'MX', timezone: 'America/Mexico_City',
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
    id: conversationId, accountId: ACCOUNT, leadId, channel: 'chat',
    lastInboundAt: new Date(),
  });
  const messageId = newId();
  await db.insert(schema.messages).values({
    id: messageId, accountId: ACCOUNT, conversationId, direction: 'inbound',
    body: 'Hola, me interesa un departamento', status: 'received',
    sentBy: { type: 'system', id: 'lead' },
    // Older than every fixed test clock, so the chat hold does not wait.
    createdAt: options.messageCreatedAt ?? new Date('2026-12-17T15:59:55.000Z'),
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
  const clock = injectedClock(() => new Date());
  return createSubscribers({
    db,
    ...(withAssistant
      ? { assistant: { model, modelId: 'mock-model', now: clock.now, sleep: clock.sleep } }
      : {}),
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
      status: 'queued',
      conversationId: seeded.conversationId,
      category: 'reply',
    });
    const requested = (await db.select().from(schema.outbox))
      .filter((row) => row.type === 'temari.message.delivery_requested.v1');
    expect(requested[0]?.envelope.data).toMatchObject({ category: 'reply', activity_id: null });
    expect((await db.select().from(schema.leads))[0]?.stage).toBe('new');
  });

  it('answers an inbound message when the account first-contact setting is off', async () => {
    const seeded = await seed(db);
    await messageSubscriber(db, TEN_AM_MX)?.(received(
      seeded.leadId, seeded.conversationId, seeded.messageId,
    ));

    const stored = await db.select().from(schema.messages);
    expect(stored.find((message) => message.direction === 'outbound')).toMatchObject({
      body: 'Hola, ¿en qué zona buscas?',
      conversationId: seeded.conversationId,
    });
  });

  it('logs model_unavailable when the account has no chat model', async () => {
    const seeded = await seed(db);
    const unresolved = createSubscribers({
      db,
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
    expect(await db.select().from(schema.tokenUsage)).toEqual([]);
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

    // Webhook fan-out stays; only the assistant handlers are absent.
    expect(without['temari.message.received.v1']).toHaveLength(1);
    expect(withAssistant['temari.message.received.v1']).toHaveLength(3);
  });

  it('makes first contact on the owned conversation when an api lead is ingested', async () => {
    vi.setSystemTime(TEN_AM_MX());
    try {
      const leadId = await seedNewLead(db, { firstContact: 'auto' });
      await firstContact(db)?.(ingested(leadId));

      const conversations = await db.select().from(schema.conversations);
      const stored = await db.select().from(schema.messages);
      expect(conversations).toHaveLength(1);
      expect(conversations[0]).toMatchObject({ leadId, channel: 'chat' });
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({
        body: 'Hola, ¿en qué zona buscas?',
        direction: 'outbound',
        status: 'queued',
        conversationId: conversations[0]!.id,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not make first contact for a csv lead even when the account is auto', async () => {
    const leadId = await seedNewLead(db, { firstContact: 'auto' });
    await firstContact(db)?.(ingested(leadId, 'csv', true));

    expect(await db.select().from(schema.messages)).toEqual([]);
    expect(await db.select().from(schema.tokenUsage)).toEqual([]);
  });

  it('skips first contact by default and logs account_off', async () => {
    const leadId = await seedNewLead(db);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      await firstContact(db)?.(ingested(leadId));
      expect(log).toHaveBeenCalledWith(JSON.stringify({
        event: 'assistant_first_contact_skipped', lead_id: leadId, reason: 'account_off',
      }));
    } finally {
      log.mockRestore();
    }

    expect(await db.select().from(schema.messages)).toEqual([]);
    expect(await db.select().from(schema.tokenUsage)).toEqual([]);
  });

  it('makes first contact when the account setting is auto', async () => {
    vi.setSystemTime(TEN_AM_MX());
    try {
      const leadId = await seedNewLead(db, { firstContact: 'auto' });
      await firstContact(db)?.(ingested(leadId));

      expect(await db.select().from(schema.messages)).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets a true lead override force first contact with the account off', async () => {
    vi.setSystemTime(TEN_AM_MX());
    try {
      const leadId = await seedNewLead(db);
      await firstContact(db)?.(ingested(leadId, 'api', true));

      expect(await db.select().from(schema.messages)).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets a false lead override block first contact with the account auto', async () => {
    const leadId = await seedNewLead(db, { firstContact: 'auto' });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      await firstContact(db)?.(ingested(leadId, 'api', false));
      expect(log).toHaveBeenCalledWith(JSON.stringify({
        event: 'assistant_first_contact_skipped', lead_id: leadId, reason: 'lead_override',
      }));
    } finally {
      log.mockRestore();
    }

    expect(await db.select().from(schema.messages)).toEqual([]);
    expect(await db.select().from(schema.tokenUsage)).toEqual([]);
  });

  it('schedules nothing on first contact when the opener knob is lead', async () => {
    const leadId = await seedNewLead(db);
    await executeCommand(db, 'assistant_config.create', {
      knobs: { ...DEFAULT_ASSISTANT_KNOBS, opener: 'lead' },
    }, {
      accountId: ACCOUNT,
      actor: { type: 'api_key', id: 'test' },
      scopes: ['connections:write'],
      correlationId: 'opener_lead',
    });

    await firstContact(db)?.(ingested(leadId));

    expect(await db.select().from(schema.messages)).toEqual([]);
    expect(await db.select().from(schema.tokenUsage)).toEqual([]);
    expect(await dueRows(db)).toEqual([]);
  });

  it('reads the opener from the lead playbook when default has opener assistant', async () => {
    const leadId = await seedNewLead(db, { firstContact: 'auto', playbook: 'property_visit' });
    const ctx = {
      accountId: ACCOUNT,
      actor: { type: 'api_key' as const, id: 'test' },
      scopes: ['connections:write' as const],
      correlationId: 'opener_playbook',
    };
    await executeCommand(db, 'assistant_config.create', {
      knobs: { ...DEFAULT_ASSISTANT_KNOBS, opener: 'assistant' },
    }, ctx);
    await executeCommand(db, 'assistant_config.create', {
      playbook: 'property_visit',
      knobs: { ...DEFAULT_ASSISTANT_KNOBS, opener: 'lead' },
    }, ctx);

    await firstContact(db)?.(ingested(leadId));

    expect(await db.select().from(schema.messages)).toEqual([]);
    expect(await db.select().from(schema.tokenUsage)).toEqual([]);
    expect(await dueRows(db)).toEqual([]);
  });

  it('does not make first contact for a lead whose assistant is not active', async () => {
    const leadId = await seedNewLead(db, { assistantState: 'handoff', firstContact: 'auto' });
    await firstContact(db)?.(ingested(leadId));

    expect(await db.select().from(schema.messages)).toEqual([]);
    expect(await db.select().from(schema.tokenUsage)).toEqual([]);
  });

  it('skips first contact without throwing when the account has no chat model', async () => {
    const leadId = await seedNewLead(db, { firstContact: 'auto' });
    const subscriber = assistantSubscribers({ db, modelFor: async () => null })
      ['temari.lead.ingested.v1']?.[0];
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      await expect(subscriber?.(ingested(leadId))).resolves.toBeUndefined();
    } finally {
      log.mockRestore();
    }

    expect(await db.select().from(schema.messages)).toEqual([]);
    expect(await db.select().from(schema.tokenUsage)).toEqual([]);
  });

  it('produces only one first message when the ingested event is delivered twice', async () => {
    vi.setSystemTime(TEN_AM_MX());
    try {
      const leadId = await seedNewLead(db, { firstContact: 'auto' });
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
    const leadId = await seedNewLead(db, { firstContact: 'auto' });
    await pinOldGate(db, leadId);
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
      const leadId = await seedNewLead(db, { firstContact: 'auto' });
      await firstContact(db, TEN_AM_MX)?.(ingested(leadId));

      const stored = await db.select().from(schema.messages);
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({
        body: 'Hola, ¿en qué zona buscas?',
        direction: 'outbound',
        status: 'queued',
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
      const leadId = await seedNewLead(db, { firstContact: 'auto' });
      const at0900 = () => new Date('2026-12-18T15:00:00.000Z');
      await dueSubscriber(db, at0900)?.(dueEvent(leadId));

      const stored = await db.select().from(schema.messages);
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({
        body: 'Hola, ¿en qué zona buscas?',
        direction: 'outbound',
        status: 'queued',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips a quiet-hours-deferred first contact at due time when the account is off', async () => {
    const leadId = await seedNewLead(db, { firstContact: 'auto' });
    await pinOldGate(db, leadId);
    await firstContact(db, () => new Date('2026-12-18T05:00:00.000Z'))?.(ingested(leadId));
    expect(await dueRows(db)).toHaveLength(1);

    await db.update(schema.accounts).set({ firstContact: 'off' })
      .where(eq(schema.accounts.id, ACCOUNT));
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      vi.setSystemTime(TEN_AM_MX());
      const at0900 = () => new Date('2026-12-18T15:00:00.000Z');
      await dueSubscriber(db, at0900)?.(dueEvent(leadId));
      expect(log).toHaveBeenCalledWith(JSON.stringify({
        event: 'assistant_first_contact_skipped', lead_id: leadId, reason: 'account_off',
      }));
    } finally {
      log.mockRestore();
      vi.useRealTimers();
    }

    expect(await db.select().from(schema.messages)).toEqual([]);
    expect(await db.select().from(schema.tokenUsage)).toEqual([]);
    expect(await dueRows(db)).toHaveLength(1);
  });

  it('makes a quiet-hours-deferred first contact with lead override true on an off account', async () => {
    const leadId = await seedNewLead(db);
    await pinOldGate(db, leadId);
    const at2300 = () => new Date('2026-12-18T05:00:00.000Z');
    await firstContact(db, at2300)?.(ingested(leadId, 'api', true));
    expect(await db.select().from(schema.messages)).toEqual([]);
    const deferred = await dueRows(db);
    expect(deferred).toHaveLength(1);
    expect(deferred[0]!.envelope.data).toMatchObject({
      lead_id: leadId,
      purpose: 'first_contact',
      step: 0,
      first_contact: true,
    });

    vi.setSystemTime(TEN_AM_MX());
    try {
      const at0900 = () => new Date('2026-12-18T15:00:00.000Z');
      await dueSubscriber(db, at0900)?.(deferred[0]!.envelope);

      const stored = await db.select().from(schema.messages);
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({
        body: 'Hola, ¿en qué zona buscas?',
        direction: 'outbound',
        status: 'queued',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips a due first contact with lead override false on an auto account', async () => {
    const leadId = await seedNewLead(db, { firstContact: 'auto' });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      vi.setSystemTime(TEN_AM_MX());
      const at0900 = () => new Date('2026-12-18T15:00:00.000Z');
      await dueSubscriber(db, at0900)?.(dueEvent(leadId, { firstContact: false }));
      expect(log).toHaveBeenCalledWith(JSON.stringify({
        event: 'assistant_first_contact_skipped', lead_id: leadId, reason: 'lead_override',
      }));
    } finally {
      log.mockRestore();
      vi.useRealTimers();
    }

    expect(await db.select().from(schema.messages)).toEqual([]);
    expect(await db.select().from(schema.tokenUsage)).toEqual([]);
  });

  it('reschedules a due event that fires at 22:00 local without messaging', async () => {
    const leadId = await seedNewLead(db, { firstContact: 'auto' });
    await pinOldGate(db, leadId);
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

  it('schedules a custom follow-up at its own hours and hands off at its own deadline', async () => {
    const seeded = await seed(db);
    await pinKnobs(db, seeded.conversationId, {
      follow_up_custom: { steps_hours: [2, 4], handoff_after_hours: 6 },
    });
    await messageSubscriber(db, TEN_AM_MX)?.(received(
      seeded.leadId, seeded.conversationId, seeded.messageId,
    ));

    const rows = await dueRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.availableAt.toISOString()).toBe('2026-12-17T18:00:00.000Z');
    expect(rows[0]!.envelope.data).toMatchObject({
      purpose: 'follow_up',
      step: 0,
      silence_from: '2026-12-17T16:00:00.000Z',
    });
    const reply = (await db.select().from(schema.messages))
      .find((message) => message.direction === 'outbound')!;

    const atDeadline = () => new Date('2026-12-17T22:00:00.000Z');
    await dueSubscriber(db, atDeadline)?.(dueEvent(seeded.leadId, {
      purpose: 'follow_up',
      step: 2,
      silenceFrom: '2026-12-17T16:00:00.000Z',
      afterMessageId: reply.id,
    }));
    const handoff = (await db.select().from(schema.outbox))
      .find((row) => row.type === 'temari.lead.handed_off.v1');
    expect(handoff?.envelope.data).toMatchObject({ reason: 'no reply' });
    const [lead] = await db.select().from(schema.leads);
    expect(lead?.assistantState).toBe('handoff');
  });

  it('sends a first contact at 03:00 local when no quiet hours are set', async () => {
    const leadId = await seedNewLead(db, { firstContact: 'auto' });
    await firstContact(db, () => new Date('2026-12-18T09:00:00.000Z'))?.(ingested(leadId));

    expect(await db.select().from(schema.messages)).toHaveLength(1);
  });

  it('does not hold a first contact outside the calendar hours', async () => {
    const leadId = await seedNewLead(db, { firstContact: 'auto' });
    await db.insert(schema.agentAvailability).values({
      id: newId(), accountId: ACCOUNT, weekday: 1, startMinute: 540, endMinute: 1080,
      timezone: 'America/Mexico_City',
    });
    // Saturday 03:00 Mexico City: the calendar is closed, the agent is not gated by it.
    await firstContact(db, () => new Date('2026-12-19T09:00:00.000Z'))?.(ingested(leadId));

    expect(await db.select().from(schema.messages)).toHaveLength(1);
  });

  it('sends a follow-up scheduled for 03:00 local when no quiet hours are set', async () => {
    const seeded = await seed(db);
    const at0300 = () => new Date('2026-12-18T09:00:00.000Z');
    await messageSubscriber(db, at0300)?.(received(
      seeded.leadId, seeded.conversationId, seeded.messageId,
    ));

    const rows = await dueRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.availableAt.toISOString()).toBe('2026-12-19T09:00:00.000Z');
  });

  it('holds a follow-up by the gate timezone, not the account timezone', async () => {
    const seeded = await seed(db);
    await pinKnobs(db, seeded.conversationId, {
      quiet_hours: { start: '21:00', end: '09:00', timezone: 'Europe/Madrid' },
    });
    // 15:30 in Mexico City but 22:30 in Madrid: held by the gate's own timezone.
    await messageSubscriber(db, () => new Date('2026-12-17T21:30:00.000Z'))?.(received(
      seeded.leadId, seeded.conversationId, seeded.messageId,
    ));

    const rows = await dueRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.availableAt.toISOString()).toBe('2026-12-19T08:00:00.000Z');
  });

  it('schedules a visit reminder at 03:00 local when no quiet hours are set', async () => {
    const seeded = await seed(db);
    const startsAt = new Date('2026-12-19T09:00:00.000Z');
    const activityId = await seedAppointment(db, seeded.leadId, { startsAt });

    await bookedSubscriber(db, () => new Date('2026-12-18T09:00:00.000Z'))?.(
      bookedEvent(activityId, seeded.leadId, startsAt),
    );

    const rows = await dueRows(db);
    const byStep = new Map(rows.map((row) =>
      [(row.envelope.data as { step: number }).step, row.availableAt.toISOString()]));
    expect(byStep.get(0)).toBe('2026-12-18T09:00:00.000Z');
  });

  it('uses custom quiet hours to defer a follow-up', async () => {
    const seeded = await seedAwaitingFollowUp(db);
    await pinKnobs(db, seeded.conversationId, {
      quiet_hours: { start: '20:00', end: '11:00' },
    });
    const at10 = () => new Date('2026-12-18T16:00:00.000Z');
    await dueSubscriber(db, at10)?.(dueEvent(seeded.leadId, {
      purpose: 'follow_up',
      step: 0,
      silenceFrom: SILENCE_FROM,
      afterMessageId: seeded.replyId,
    }));

    expect(await outboundMessages(db)).toHaveLength(1);
    const rows = await dueRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.availableAt.toISOString()).toBe('2026-12-18T17:00:00.000Z');
    expect(rows[0]!.envelope.data).toMatchObject({
      purpose: 'follow_up',
      step: 0,
      silence_from: SILENCE_FROM,
      after_message_id: seeded.replyId,
    });
  });

  it('uses custom quiet hours to defer a visit reminder', async () => {
    const seeded = await seed(db);
    const startsAt = new Date('2026-12-20T17:00:00.000Z');
    const activityId = await seedAppointment(db, seeded.leadId, { startsAt });
    await pinKnobs(db, seeded.conversationId, {
      quiet_hours: { start: '20:00', end: '11:00' },
    });
    const at10 = () => new Date('2026-12-19T16:00:00.000Z');

    await dueSubscriber(db, at10)?.(dueEvent(seeded.leadId, {
      purpose: 'visit_reminder',
      startsAt: startsAt.toISOString(),
      step: 0,
      activityId,
    }));

    expect(await outboundMessages(db)).toEqual([]);
    const rows = await dueRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.availableAt.toISOString()).toBe('2026-12-19T17:00:00.000Z');
    expect(rows[0]!.envelope.data).toMatchObject({
      purpose: 'visit_reminder',
      starts_at: startsAt.toISOString(),
      step: 0,
      activity_id: activityId,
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
    await pinKnobs(db, seeded.conversationId, { quiet_hours: OLD_DEFAULT_GATE });
    const at2200 = () => new Date('2026-12-18T04:00:00.000Z');
    await messageSubscriber(db, at2200)?.(received(
      seeded.leadId, seeded.conversationId, seeded.messageId,
    ));
    const rows = await dueRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.availableAt.toISOString()).toBe('2026-12-19T15:00:00.000Z');
  });

  it('runs a due follow-up, logs reply.v12 and schedules step 1 with the new message id', async () => {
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
        body: '¿Sigue en pie tu búsqueda de departamento?', status: 'queued',
      });
      expect(system).toContain('Este turno es un seguimiento: el lead no respondió tu último mensaje.');
      expect(system).toContain('asistente virtual de Test broker');
      expect(system).not.toContain('asistente virtual de Temari');
      expect(system).not.toContain('para el corredor');
      expect(system).not.toMatch(/Reglamento|art\. 50|\bUE\b/i);
      const [usage] = await db.select().from(schema.tokenUsage);
      expect(usage).toMatchObject({ accountId: ACCOUNT, inputTokens: 10, outputTokens: 6 });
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

    expect(await db.select().from(schema.tokenUsage)).toEqual([]);
    expect((await db.select().from(schema.messages))
      .filter((message) => message.direction === 'outbound')).toHaveLength(1);
    expect(await dueRows(db)).toEqual([]);
  });

  it('skips a due follow-up after a human reply', async () => {
    const seeded = await seedAwaitingFollowUp(db);
    await db.insert(schema.messages).values({
      id: newId(), accountId: ACCOUNT, conversationId: seeded.conversationId,
      direction: 'outbound', body: 'Yo le escribo', status: 'sent',
      sentBy: { type: 'api_key', id: 'agent' },
      createdAt: new Date('2026-12-18T15:00:00.000Z'),
    });
    const atDay1 = () => new Date('2026-12-18T16:00:00.000Z');
    await dueSubscriber(db, atDay1)?.(dueEvent(seeded.leadId, {
      purpose: 'follow_up', step: 0, silenceFrom: SILENCE_FROM, afterMessageId: seeded.replyId,
    }));

    expect(await db.select().from(schema.tokenUsage)).toEqual([]);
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
    const subscriber = assistantSubscribers({ db, modelFor: async () => null, now: atDay10 })
      ['temari.assistant.due.v1']?.[0];
    await subscriber?.(dueEvent(seeded.leadId, {
      purpose: 'follow_up', step: 3, silenceFrom: SILENCE_FROM, afterMessageId: seeded.replyId,
    }));

    const handoff = (await db.select().from(schema.outbox))
      .find((row) => row.type === 'temari.lead.handed_off.v1');
    expect(handoff?.envelope.data).toMatchObject({ reason: 'no reply' });
    const [lead] = await db.select().from(schema.leads);
    expect(lead?.assistantState).toBe('handoff');
    expect(await db.select().from(schema.tokenUsage)).toEqual([]);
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
    expect(await db.select().from(schema.tokenUsage)).toEqual([]);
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
      expect(followUp).toMatchObject({ status: 'queued' });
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
    const subscriber = assistantSubscribers({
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

    expect(await db.select().from(schema.tokenUsage)).toEqual([]);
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

function bookedEvent(
  activityId: string,
  leadId: string | null,
  startsAt: Date,
): EventEnvelope {
  const endsAt = new Date(startsAt.getTime() + 3_600_000);
  return EventEnvelope.parse({
    specversion: '1.0',
    id: newId(),
    type: 'temari.appointment.booked.v1',
    source: `temari/accounts/${ACCOUNT}`,
    subject: `activity/${activityId}`,
    time: new Date().toISOString(),
    data: {
      activity_id: activityId,
      lead_id: leadId,
      property_id: null,
      starts_at: startsAt.toISOString(),
      ends_at: endsAt.toISOString(),
      ref_source: null,
      ref_id: null,
    },
    temariactor: { type: 'api_key', id: 'test_key' },
    temaricorrelation: 'cmd_test',
  });
}

function updatedEvent(
  activityId: string,
  leadId: string | null,
  startsAt: Date,
  previousStartsAt: Date,
): EventEnvelope {
  const endsAt = new Date(startsAt.getTime() + 3_600_000);
  return EventEnvelope.parse({
    specversion: '1.0',
    id: newId(),
    type: 'temari.appointment.updated.v1',
    source: `temari/accounts/${ACCOUNT}`,
    subject: `activity/${activityId}`,
    time: new Date().toISOString(),
    data: {
      activity_id: activityId,
      lead_id: leadId,
      property_id: null,
      starts_at: startsAt.toISOString(),
      ends_at: endsAt.toISOString(),
      previous_starts_at: previousStartsAt.toISOString(),
      ref_source: null,
      ref_id: null,
    },
    temariactor: { type: 'api_key', id: 'test_key' },
    temaricorrelation: 'cmd_test',
  });
}

async function seedAppointment(
  db: Db,
  leadId: string | null,
  options: { startsAt: Date; status?: string; calendarId?: string },
): Promise<string> {
  const activityId = newId();
  await db.insert(schema.activities).values({
    id: activityId,
    accountId: ACCOUNT,
    leadId,
    calendarId: options.calendarId ?? null,
    kind: 'appointment',
    status: options.status ?? 'scheduled',
    startsAt: options.startsAt,
    endsAt: new Date(options.startsAt.getTime() + 3_600_000),
    createdBy: { type: 'api_key', id: 'test_key' },
  });
  return activityId;
}

function bookedSubscriber(db: Db, now: () => Date = TEN_AM_MX) {
  return assistantSubscribers({
    db, model: firstContactModel(), modelId: 'mock-model', now,
  })['temari.appointment.booked.v1']?.[0];
}

function updatedSubscriber(db: Db, now: () => Date = TEN_AM_MX) {
  return assistantSubscribers({
    db, model: firstContactModel(), modelId: 'mock-model', now,
  })['temari.appointment.updated.v1']?.[0];
}

function outboundMessages(db: Db) {
  return db.select().from(schema.messages).then((rows) =>
    rows.filter((message) => message.direction === 'outbound'));
}

describe('visit reminders', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
  });

  it('schedules nothing for a booking with no lead', async () => {
    await seed(db);
    const startsAt = new Date('2026-12-20T17:00:00.000Z');
    const activityId = await seedAppointment(db, null, { startsAt });
    const event = bookedEvent(activityId, null, startsAt);

    await bookedSubscriber(db, TEN_AM_MX)?.(event);

    expect(await dueRows(db)).toEqual([]);
  });

  it('schedules both reminders for a visit booked 3 days ahead', async () => {
    const seeded = await seed(db);
    const startsAt = new Date('2026-12-20T17:00:00.000Z');
    const activityId = await seedAppointment(db, seeded.leadId, { startsAt });
    const event = bookedEvent(activityId, seeded.leadId, startsAt);

    await bookedSubscriber(db, TEN_AM_MX)?.(event);

    const rows = await dueRows(db);
    expect(rows).toHaveLength(2);
    const reminders = rows
      .map((row) => ({ at: row.availableAt.toISOString(), data: row.envelope.data }))
      .sort((a, b) => (a.data as { step: number }).step - (b.data as { step: number }).step);
    expect(reminders[0]).toMatchObject({
      at: '2026-12-19T17:00:00.000Z',
      data: {
        lead_id: seeded.leadId, purpose: 'visit_reminder',
        starts_at: startsAt.toISOString(), step: 0, activity_id: activityId,
      },
    });
    expect(reminders[1]).toMatchObject({
      at: '2026-12-20T15:00:00.000Z',
      data: {
        lead_id: seeded.leadId, purpose: 'visit_reminder',
        starts_at: startsAt.toISOString(), step: 1, activity_id: activityId,
      },
    });

    await bookedSubscriber(db, TEN_AM_MX)?.(event);
    expect(await dueRows(db)).toHaveLength(2);
  });

  it('schedules only the 2h reminder for a visit booked 20h ahead', async () => {
    const seeded = await seed(db);
    await pinKnobs(db, seeded.conversationId, { quiet_hours: OLD_DEFAULT_GATE });
    const at2pm = () => new Date('2026-12-17T20:00:00.000Z');
    const startsAt = new Date('2026-12-18T16:00:00.000Z');
    const activityId = await seedAppointment(db, seeded.leadId, { startsAt });

    await bookedSubscriber(db, at2pm)?.(bookedEvent(activityId, seeded.leadId, startsAt));

    const rows = await dueRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.availableAt.toISOString()).toBe('2026-12-18T15:00:00.000Z');
    expect(rows[0]!.envelope.data).toMatchObject({
      lead_id: seeded.leadId,
      purpose: 'visit_reminder',
      starts_at: startsAt.toISOString(),
      step: 1,
      activity_id: activityId,
    });
  });

  it('moves a 24h target inside quiet hours to the next sendable time', async () => {
    const seeded = await seed(db);
    await pinKnobs(db, seeded.conversationId, { quiet_hours: OLD_DEFAULT_GATE });
    const startsAt = new Date('2026-12-20T04:00:00.000Z');
    const activityId = await seedAppointment(db, seeded.leadId, { startsAt });

    await bookedSubscriber(db, TEN_AM_MX)?.(bookedEvent(activityId, seeded.leadId, startsAt));

    const rows = await dueRows(db);
    const byStep = new Map(rows.map((row) =>
      [(row.envelope.data as { step: number }).step, row.availableAt.toISOString()]));
    expect(byStep.get(0)).toBe('2026-12-19T15:00:00.000Z');
    expect(byStep.get(1)).toBe('2026-12-20T02:00:00.000Z');
  });

  it('skips a 2h reminder whose next sendable time is not before the visit', async () => {
    const seeded = await seed(db);
    await pinKnobs(db, seeded.conversationId, { quiet_hours: OLD_DEFAULT_GATE });
    const startsAt = new Date('2026-12-18T13:00:00.000Z');
    const activityId = await seedAppointment(db, seeded.leadId, { startsAt });

    await bookedSubscriber(db, TEN_AM_MX)?.(bookedEvent(activityId, seeded.leadId, startsAt));

    expect(await dueRows(db)).toEqual([]);
  });

  it('sends the fixed reminder text once for a due visit reminder', async () => {
    const seeded = await seed(db);
    const startsAt = new Date('2026-12-20T17:00:00.000Z');
    const activityId = await seedAppointment(db, seeded.leadId, { startsAt });
    const now = () => new Date('2026-12-19T16:00:00.000Z');
    const event = dueEvent(seeded.leadId, {
      purpose: 'visit_reminder', startsAt: startsAt.toISOString(), step: 0, activityId,
    });
    const subscriber = dueSubscriber(db, now);

    await subscriber?.(event);
    await subscriber?.(event);

    const outbound = await outboundMessages(db);
    expect(outbound).toHaveLength(1);
    expect(outbound[0]).toMatchObject({
      body: 'Hola, te recordamos tu visita de mañana, domingo 20 de diciembre a las 11:00. Si necesitas cambiarla, respóndenos por aquí.',
      status: 'queued',
      category: 'visit_reminder',
      sentBy: { type: 'assistant', id: 'assistant' },
    });
    const requested = (await db.select().from(schema.outbox))
      .filter((row) => row.type === 'temari.message.delivery_requested.v1');
    expect(requested).toHaveLength(1);
    expect(requested[0]?.envelope.data).toMatchObject({
      message_id: outbound[0]!.id,
      category: 'visit_reminder',
      activity_id: activityId,
    });
    expect(await db.select().from(schema.tokenUsage)).toEqual([]);
  });

  it.each([
    {
      label: 'today',
      startsAt: new Date('2026-12-20T17:00:00.000Z'),
      now: new Date('2026-12-20T15:00:00.000Z'),
      step: 0,
      body: 'Hi, a reminder of your visit today, Sunday, December 20 at 11:00. If you need to change it, reply here.',
    },
    {
      label: 'tomorrow',
      startsAt: new Date('2026-12-20T17:00:00.000Z'),
      now: new Date('2026-12-19T16:00:00.000Z'),
      step: 0,
      body: 'Hi, a reminder of your visit tomorrow, Sunday, December 20 at 11:00. If you need to change it, reply here.',
    },
    {
      label: 'later',
      startsAt: new Date('2026-12-20T17:00:00.000Z'),
      now: new Date('2026-12-18T16:00:00.000Z'),
      step: 0,
      body: 'Hi, a reminder of your visit on Sunday, December 20 at 11:00. If you need to change it, reply here.',
    },
    {
      label: '2h',
      startsAt: new Date('2026-12-20T17:00:00.000Z'),
      now: new Date('2026-12-20T15:00:00.000Z'),
      step: 1,
      body: 'Hi, we expect you today at 11:00 for your visit. If something comes up, let us know here.',
    },
  ])('sends the English reminder text for $label', async ({ startsAt, now, step, body }) => {
    const seeded = await seed(db);
    await db.update(schema.messages)
      .set({ body: 'Hello, I am looking for an apartment' })
      .where(eq(schema.messages.id, seeded.messageId));
    const activityId = await seedAppointment(db, seeded.leadId, { startsAt });
    const clock = () => now;

    await dueSubscriber(db, clock)?.(dueEvent(seeded.leadId, {
      purpose: 'visit_reminder', startsAt: startsAt.toISOString(), step, activityId,
    }));

    const outbound = await outboundMessages(db);
    expect(outbound).toHaveLength(1);
    expect(outbound[0]).toMatchObject({ body, status: 'queued', category: 'visit_reminder' });
  });

  it('does not send a reminder for a cancelled visit', async () => {
    const seeded = await seed(db);
    const startsAt = new Date('2026-12-20T17:00:00.000Z');
    const activityId = await seedAppointment(db, seeded.leadId, { startsAt, status: 'cancelled' });
    const now = () => new Date('2026-12-19T16:00:00.000Z');

    await dueSubscriber(db, now)?.(dueEvent(seeded.leadId, {
      purpose: 'visit_reminder', startsAt: startsAt.toISOString(), step: 0, activityId,
    }));

    expect(await outboundMessages(db)).toEqual([]);
    expect(await dueRows(db)).toEqual([]);
  });

  it('sends the 2h reminder while the lead is in handoff', async () => {
    const seeded = await seed(db, { assistantState: 'handoff' });
    const startsAt = new Date('2026-12-20T17:00:00.000Z');
    const activityId = await seedAppointment(db, seeded.leadId, { startsAt });
    const now = () => new Date('2026-12-20T15:00:00.000Z');

    await dueSubscriber(db, now)?.(dueEvent(seeded.leadId, {
      purpose: 'visit_reminder', startsAt: startsAt.toISOString(), step: 1, activityId,
    }));

    const outbound = await outboundMessages(db);
    expect(outbound).toHaveLength(1);
    expect(outbound[0]).toMatchObject({
      body: 'Hola, te esperamos hoy a las 11:00 para tu visita. Si surge algo, avísanos por aquí.',
      status: 'queued',
    });
  });

  it('sends a visit reminder without a configured model slot', async () => {
    const seeded = await seed(db);
    const startsAt = new Date('2026-12-20T17:00:00.000Z');
    const activityId = await seedAppointment(db, seeded.leadId, { startsAt });
    const now = () => new Date('2026-12-20T15:00:00.000Z');
    const subscriber = assistantSubscribers({ db, modelFor: async () => null, now })
      ['temari.assistant.due.v1']?.[0];

    await subscriber?.(dueEvent(seeded.leadId, {
      purpose: 'visit_reminder', startsAt: startsAt.toISOString(), step: 1, activityId,
    }));

    expect(await outboundMessages(db)).toHaveLength(1);
    expect(await db.select().from(schema.tokenUsage)).toEqual([]);
  });

  it('withholds a visit reminder when reply_until has passed', async () => {
    const seeded = await seed(db);
    const startsAt = new Date('2026-12-20T17:00:00.000Z');
    const activityId = await seedAppointment(db, seeded.leadId, { startsAt });
    const now = () => new Date('2026-12-19T16:00:00.000Z');
    await db.update(schema.leads).set({ replyUntil: new Date('2026-12-19T15:00:00.000Z') })
      .where(eq(schema.leads.id, seeded.leadId));
    vi.setSystemTime(now());
    try {
      await dueSubscriber(db, now)?.(dueEvent(seeded.leadId, {
        purpose: 'visit_reminder', startsAt: startsAt.toISOString(), step: 0, activityId,
      }));
    } finally {
      vi.useRealTimers();
    }

    expect(await outboundMessages(db)).toEqual([]);
    const withheld = (await db.select().from(schema.outbox))
      .filter((row) => row.type === 'temari.message.withheld.v1');
    expect(withheld).toHaveLength(1);
    expect(withheld[0]?.envelope.data).toMatchObject({
      lead_id: seeded.leadId,
      reason: 'window_closed',
      attachments: [],
      channel: 'chat',
      category: 'visit_reminder',
      activity_id: activityId,
    });
  });

  it('defers a due reminder inside quiet hours and keeps the activity id and starts_at', async () => {
    const seeded = await seed(db);
    await pinKnobs(db, seeded.conversationId, { quiet_hours: OLD_DEFAULT_GATE });
    const startsAt = new Date('2026-12-20T17:00:00.000Z');
    const activityId = await seedAppointment(db, seeded.leadId, { startsAt });
    const at10pm = () => new Date('2026-12-19T04:00:00.000Z');

    await dueSubscriber(db, at10pm)?.(dueEvent(seeded.leadId, {
      purpose: 'visit_reminder', startsAt: startsAt.toISOString(), step: 0, activityId,
    }));

    expect(await outboundMessages(db)).toEqual([]);
    const rows = await dueRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.availableAt.toISOString()).toBe('2026-12-19T15:00:00.000Z');
    expect(rows[0]!.envelope.data).toMatchObject({
      lead_id: seeded.leadId,
      purpose: 'visit_reminder',
      starts_at: startsAt.toISOString(),
      step: 0,
      activity_id: activityId,
    });
  });

  it('says hoy when a deferred 24h reminder goes out the same local day as the visit', async () => {
    const seeded = await seed(db);
    const startsAt = new Date('2026-12-21T05:00:00.000Z');
    const activityId = await seedAppointment(db, seeded.leadId, { startsAt });
    const now = () => new Date('2026-12-20T15:00:00.000Z');

    await dueSubscriber(db, now)?.(dueEvent(seeded.leadId, {
      purpose: 'visit_reminder', startsAt: startsAt.toISOString(), step: 0, activityId,
    }));

    const outbound = await outboundMessages(db);
    expect(outbound).toHaveLength(1);
    expect(outbound[0]).toMatchObject({
      body: 'Hola, te recordamos tu visita de hoy, domingo 20 de diciembre a las 23:00. Si necesitas cambiarla, respóndenos por aquí.',
      status: 'queued',
    });
  });

  it.each([
    { state: 'opted_out', set: async (leadId: string) => {
      await db.update(schema.leads).set({ assistantState: 'opted_out' })
        .where(eq(schema.leads.id, leadId));
    } },
    { state: 'trashed', set: async (leadId: string) => {
      await db.update(schema.leads).set({ stage: 'trash' })
        .where(eq(schema.leads.id, leadId));
    } },
  ])('skips a reminder for a $state lead without throwing', async ({ set }) => {
    const seeded = await seed(db);
    const startsAt = new Date('2026-12-20T17:00:00.000Z');
    const activityId = await seedAppointment(db, seeded.leadId, { startsAt });
    const now = () => new Date('2026-12-19T16:00:00.000Z');
    await set(seeded.leadId);

    await expect(dueSubscriber(db, now)?.(dueEvent(seeded.leadId, {
      purpose: 'visit_reminder', startsAt: startsAt.toISOString(), step: 0, activityId,
    }))).resolves.toBeUndefined();

    expect(await outboundMessages(db)).toEqual([]);
    expect(await dueRows(db)).toEqual([]);
  });
  it('schedules reminders for the new time and skips the old due', async () => {
    const seeded = await seed(db);
    const oldStarts = new Date('2026-12-20T17:00:00.000Z');
    const newStarts = new Date('2026-12-22T17:00:00.000Z');
    const activityId = await seedAppointment(db, seeded.leadId, { startsAt: oldStarts });
    await bookedSubscriber(db, TEN_AM_MX)?.(bookedEvent(activityId, seeded.leadId, oldStarts));

    await db.update(schema.activities)
      .set({ startsAt: newStarts, endsAt: new Date(newStarts.getTime() + 3_600_000) })
      .where(eq(schema.activities.id, activityId));
    await updatedSubscriber(db, TEN_AM_MX)?.(
      updatedEvent(activityId, seeded.leadId, newStarts, oldStarts),
    );

    const rows = await dueRows(db);
    const forStarts = (starts: Date) => rows.filter((row) =>
      (row.envelope.data as { starts_at?: string }).starts_at === starts.toISOString());
    expect(forStarts(newStarts)).toHaveLength(2);
    expect(forStarts(oldStarts)).toHaveLength(2);

    const oldDue = forStarts(oldStarts).find((row) =>
      (row.envelope.data as { step: number }).step === 0)!;
    await dueSubscriber(db, () => new Date('2026-12-19T17:00:00.000Z'))?.(oldDue.envelope);
    expect(await outboundMessages(db)).toEqual([]);

    const newDue = forStarts(newStarts).find((row) =>
      (row.envelope.data as { step: number }).step === 0)!;
    await dueSubscriber(db, () => new Date('2026-12-21T17:00:00.000Z'))?.(newDue.envelope);
    const outbound = await outboundMessages(db);
    expect(outbound).toHaveLength(1);
    expect(outbound[0]?.body).toContain('martes 22 de diciembre a las 11:00');
  });

  it('sends each reminder once when a visit moves away and back', async () => {
    const seeded = await seed(db);
    const first = new Date('2026-12-20T17:00:00.000Z');
    const away = new Date('2026-12-22T17:00:00.000Z');
    const activityId = await seedAppointment(db, seeded.leadId, { startsAt: first });
    await bookedSubscriber(db, TEN_AM_MX)?.(bookedEvent(activityId, seeded.leadId, first));

    await db.update(schema.activities)
      .set({ startsAt: away, endsAt: new Date(away.getTime() + 3_600_000) })
      .where(eq(schema.activities.id, activityId));
    await updatedSubscriber(db, TEN_AM_MX)?.(
      updatedEvent(activityId, seeded.leadId, away, first),
    );
    await db.update(schema.activities)
      .set({ startsAt: first, endsAt: new Date(first.getTime() + 3_600_000) })
      .where(eq(schema.activities.id, activityId));
    await updatedSubscriber(db, TEN_AM_MX)?.(
      updatedEvent(activityId, seeded.leadId, first, away),
    );

    const rows = await dueRows(db);
    const firstStep0 = rows.filter((row) =>
      (row.envelope.data as { starts_at?: string; step: number }).starts_at === first.toISOString()
      && (row.envelope.data as { step: number }).step === 0);
    const awayStep0 = rows.find((row) =>
      (row.envelope.data as { starts_at?: string; step: number }).starts_at === away.toISOString()
      && (row.envelope.data as { step: number }).step === 0)!;
    expect(firstStep0).toHaveLength(2);

    await dueSubscriber(db, () => new Date('2026-12-21T17:00:00.000Z'))?.(awayStep0.envelope);
    expect(await outboundMessages(db)).toEqual([]);

    const now = () => new Date('2026-12-19T17:00:00.000Z');
    const subscriber = dueSubscriber(db, now);
    for (const row of firstStep0) await subscriber?.(row.envelope);
    expect(await outboundMessages(db)).toHaveLength(1);
  });
});

describe('visit reminder in a named calendar', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
  });

  /** A Madrid calendar on the Mexico account, Mon-Fri 09:00-18:00 Madrid time. */
  async function seedMadridCalendar(): Promise<string> {
    const calendarId = newId();
    await db.insert(schema.calendars).values({
      id: calendarId, accountId: ACCOUNT, name: 'madrid', timezone: 'Europe/Madrid',
    });
    await db.insert(schema.agentAvailability).values([1, 2, 3, 4, 5].map((weekday) => ({
      id: newId(), accountId: ACCOUNT, calendarId, weekday, startMinute: 540, endMinute: 1080,
      timezone: 'Europe/Madrid',
    })));
    return calendarId;
  }

  it('words the reminder in the chat timezone when the calendar matches it, without naming the zone', async () => {
    const seeded = await seed(db);
    const calendarId = await seedMadridCalendar();
    // The chat is in Madrid, so the reminder reads the visit's own clock, 18:00 in Madrid.
    await db.update(schema.leads).set({ timezone: 'Europe/Madrid' }).where(eq(schema.leads.id, seeded.leadId));
    const startsAt = new Date('2026-12-20T17:00:00.000Z'); // 18:00 in Madrid, 11:00 in Mexico City
    const activityId = await seedAppointment(db, seeded.leadId, { startsAt, calendarId });

    await dueSubscriber(db, () => new Date('2026-12-19T16:00:00.000Z'))?.(dueEvent(seeded.leadId, {
      purpose: 'visit_reminder', startsAt: startsAt.toISOString(), step: 0, activityId,
    }));

    const outbound = await outboundMessages(db);
    expect(outbound).toHaveLength(1);
    expect(outbound[0]).toMatchObject({
      body: 'Hola, te recordamos tu visita de mañana, domingo 20 de diciembre a las 18:00. Si necesitas cambiarla, respóndenos por aquí.',
    });
  });

  it('words the reminder in the response timezone without a chat zone and names that zone', async () => {
    const seeded = await seed(db);
    const calendarId = await seedMadridCalendar();
    const startsAt = new Date('2026-12-20T17:00:00.000Z'); // 18:00 in Madrid, 11:00 in Mexico City
    const activityId = await seedAppointment(db, seeded.leadId, { startsAt, calendarId });

    await dueSubscriber(db, () => new Date('2026-12-19T16:00:00.000Z'))?.(dueEvent(seeded.leadId, {
      purpose: 'visit_reminder', startsAt: startsAt.toISOString(), step: 0, activityId,
    }));

    // No chat zone: the account zone (Mexico City) is the response zone, so the visit reads 11:00 there.
    const outbound = await outboundMessages(db);
    expect(outbound).toHaveLength(1);
    expect(outbound[0]).toMatchObject({
      body: 'Hola, te recordamos tu visita de mañana, domingo 20 de diciembre a las 11:00 (hora de Ciudad de México). Si necesitas cambiarla, respóndenos por aquí.',
    });
  });

  it('sends the reminder outside the calendar hours: the calendar never holds a message', async () => {
    const seeded = await seed(db);
    const calendarId = await seedMadridCalendar();
    const startsAt = new Date('2026-12-20T17:00:00.000Z');
    const activityId = await seedAppointment(db, seeded.leadId, { startsAt, calendarId });

    await dueSubscriber(db, () => new Date('2026-12-19T02:00:00.000Z'))?.(dueEvent(seeded.leadId, {
      purpose: 'visit_reminder', startsAt: startsAt.toISOString(), step: 0, activityId,
    }));

    expect(await outboundMessages(db)).toHaveLength(1);
  });
});

describe('rebook offer', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
  });

  const at = new Date('2026-12-19T16:00:00.000Z');
  const startsAt = new Date('2026-12-19T15:00:00.000Z');

  async function withFixedTime<T>(date: Date, fn: () => Promise<T>): Promise<T> {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(date);
    try {
      return await fn();
    } finally {
      vi.useRealTimers();
    }
  }

  async function outcomeEvent(
    activityId: string,
    outcome: 'held' | 'no_show',
  ): Promise<EventEnvelope> {
    await executeCommand(db, 'appointment.outcome', {
      activity_id: activityId,
      outcome,
    }, {
      accountId: ACCOUNT,
      actor: { type: 'api_key', id: 'test_key' },
      scopes: ['leads:write'],
      correlationId: 'cmd_outcome',
    });
    const row = (await db.select().from(schema.outbox))
      .filter((entry) => entry.type === 'temari.appointment.completed.v1')
      .at(-1);
    if (!row) throw new Error('completed event not emitted');
    return row.envelope;
  }

  function completedSubscriber(db: Db, now: () => Date, model = firstContactModel()) {
    return assistantSubscribers({
      db, model, modelId: 'mock-model', now,
    })['temari.appointment.completed.v1']?.[0];
  }

  it('gives the rebook run the host tools', async () => {
    const seeded = await seed(db);
    const activityId = await seedAppointment(db, seeded.leadId, { startsAt });
    const close = vi.fn(async () => {});
    const hostTools = vi.fn(async () => ({ tools: {}, close }));
    const subscriber = assistantSubscribers({
      db, model: firstContactModel(), modelId: 'mock-model', hostTools, now: () => at,
    })['temari.appointment.completed.v1']?.[0];

    await withFixedTime(at, async () => {
      const event = await outcomeEvent(activityId, 'no_show');
      await subscriber?.(event);
    });

    expect(hostTools).toHaveBeenCalledWith(ACCOUNT, null);
    expect(close).toHaveBeenCalledTimes(1);
    expect(await outboundMessages(db)).toHaveLength(1);
  });

  it('sends one rebook message for a no_show on a lead resumed by the outcome', async () => {
    const seeded = await seed(db, { assistantState: 'handoff' });
    const activityId = await seedAppointment(db, seeded.leadId, { startsAt });
    let system = '';
    const model = new MockLanguageModelV4({
      modelId: 'mock-model',
      doGenerate: async (options) => {
        system = JSON.stringify((options.prompt as Array<{ role: string; content: unknown }>)
          .filter((message) => message.role === 'system'));
        return {
          content: [{ type: 'text' as const, text: 'Claro, ¿qué día te acomoda para tu visita?' }],
          finishReason: { unified: 'stop' as const, raw: 'stop' },
          usage: {
            inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 6, text: 6, reasoning: 0 },
          },
          warnings: [],
        };
      },
    });

    await withFixedTime(at, async () => {
      const event = await outcomeEvent(activityId, 'no_show');
      const [lead] = await db.select().from(schema.leads);
      expect(lead?.assistantState).toBe('active');
      const resumed = (await db.select().from(schema.outbox))
        .find((row) => row.type === 'temari.lead.assistant_resumed.v1');
      expect(resumed?.envelope.data).toMatchObject({
        lead_id: seeded.leadId,
        cause: 'no_show',
      });
      // The resumed subscriber ignores cause no_show, so the rebook run owns the message.
      await assistantSubscribers({
        db, model, modelId: 'mock-model', now: () => at,
      })['temari.lead.assistant_resumed.v1']?.[0]?.(resumed!.envelope);
      await completedSubscriber(db, () => at, model)?.(event);
    });

    const outbound = await outboundMessages(db);
    expect(outbound).toHaveLength(1);
    expect(outbound[0]).toMatchObject({
      body: 'Claro, ¿qué día te acomoda para tu visita?',
      status: 'queued',
      category: 'rebook',
    });
    const requested = (await db.select().from(schema.outbox))
      .filter((row) => row.type === 'temari.message.delivery_requested.v1');
    expect(requested).toHaveLength(1);
    expect(requested[0]?.envelope.data).toMatchObject({
      message_id: outbound[0]!.id,
      category: 'rebook',
      activity_id: activityId,
    });
    const visit = new Intl.DateTimeFormat('es-MX', {
      dateStyle: 'full',
      timeStyle: 'short',
      timeZone: 'America/Mexico_City',
    }).format(startsAt);
    expect(system).toContain(`Este turno es una reagenda: el lead no llegó a la visita del ${visit}.`);
    const usage = await db.select().from(schema.tokenUsage);
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ accountId: ACCOUNT, inputTokens: 10, outputTokens: 6 });
    const followUps = (await dueRows(db))
      .filter((row) => (row.envelope.data as { purpose: string }).purpose === 'follow_up');
    expect(followUps).toHaveLength(1);
    expect(followUps[0]!.envelope.data).toMatchObject({
      purpose: 'follow_up',
      step: 0,
      after_message_id: outbound[0]!.id,
    });
  });

  it('books nothing on a yes given before the missed visit', async () => {
    const seeded = await seed(db);
    await db.insert(schema.messages).values({
      id: newId(), accountId: ACCOUNT, conversationId: seeded.conversationId, direction: 'inbound',
      body: 'Sí, el lunes a las 10 me funciona', status: 'received',
      sentBy: { type: 'system', id: 'lead' }, createdAt: new Date('2026-12-18T12:00:00.000Z'),
    });
    await db.insert(schema.agentAvailability).values(Array.from({ length: 7 }, (_, weekday) => ({
      id: newId(), accountId: ACCOUNT, weekday, startMinute: 0, endMinute: 1440, timezone: 'UTC',
    })));
    const activityId = await seedAppointment(db, seeded.leadId, { startsAt });
    const toolResults: string[] = [];
    const model = new MockLanguageModelV4({
      modelId: 'mock-model',
      doGenerate: async ({ prompt }) => {
        const results = (prompt as Array<{ content: unknown }>)
          .flatMap((message) => (Array.isArray(message.content) ? message.content : []) as Array<{ type?: string }>)
          .filter((part) => part.type === 'tool-result');
        if (results.length > 0) {
          toolResults.push(JSON.stringify(results));
          return {
            content: [{ type: 'text' as const, text: 'Te propongo otro horario.' }],
            finishReason: { unified: 'stop' as const, raw: 'stop' },
            usage: {
              inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 6, text: 6, reasoning: 0 },
            },
            warnings: [],
          };
        }
        return {
          content: [{
            type: 'tool-call' as const,
            toolCallId: 'call-book',
            toolName: 'book_appointment',
            input: JSON.stringify({ requested_at: '2026-12-21T10:00' }),
          }],
          finishReason: { unified: 'tool-calls' as const, raw: 'tool_calls' },
          usage: {
            inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 6, text: 6, reasoning: 0 },
          },
          warnings: [],
        };
      },
    });

    await withFixedTime(at, async () => {
      const event = await outcomeEvent(activityId, 'no_show');
      await completedSubscriber(db, () => at, model)?.(event);
    });

    expect(toolResults.join('')).toContain('needs_confirmation');
    const booked = (await db.select().from(schema.activities))
      .filter((row) => row.kind === 'appointment' && row.status === 'scheduled');
    expect(booked).toEqual([]);
  });

  it('does nothing when the visit was held', async () => {
    const seeded = await seed(db);
    const activityId = await seedAppointment(db, seeded.leadId, { startsAt });

    await withFixedTime(at, async () => {
      const event = await outcomeEvent(activityId, 'held');
      await completedSubscriber(db, () => at)?.(event);
    });

    expect(await db.select().from(schema.tokenUsage)).toEqual([]);
    expect(await outboundMessages(db)).toEqual([]);
  });

  it('does nothing for a paused lead', async () => {
    const seeded = await seed(db, { assistantState: 'paused' });
    const activityId = await seedAppointment(db, seeded.leadId, { startsAt });

    await withFixedTime(at, async () => {
      const event = await outcomeEvent(activityId, 'no_show');
      await completedSubscriber(db, () => at)?.(event);
    });

    expect(await db.select().from(schema.tokenUsage)).toEqual([]);
    expect(await outboundMessages(db)).toEqual([]);
    const [lead] = await db.select().from(schema.leads);
    expect(lead?.assistantState).toBe('paused');
  });

  it('runs the rebook offer at once at 22:00 local when no quiet hours are set', async () => {
    const seeded = await seed(db);
    const quietAt = new Date('2026-12-19T04:00:00.000Z');
    const visit = new Date('2026-12-19T03:00:00.000Z');
    const activityId = await seedAppointment(db, seeded.leadId, { startsAt: visit });

    await withFixedTime(quietAt, async () => {
      const event = await outcomeEvent(activityId, 'no_show');
      await completedSubscriber(db, () => quietAt)?.(event);
    });

    const outbound = await outboundMessages(db);
    expect(outbound).toHaveLength(1);
    expect(outbound[0]).toMatchObject({ category: 'rebook' });
    const deferred = (await dueRows(db))
      .filter((row) => (row.envelope.data as { purpose?: string }).purpose === 'rebook');
    expect(deferred).toEqual([]);
  });

  it('defers the rebook offer inside quiet hours and runs it at the next sendable time', async () => {
    const seeded = await seed(db);
    await pinKnobs(db, seeded.conversationId, { quiet_hours: OLD_DEFAULT_GATE });
    const quietAt = new Date('2026-12-19T04:00:00.000Z');
    const visit = new Date('2026-12-19T03:00:00.000Z');
    const activityId = await seedAppointment(db, seeded.leadId, { startsAt: visit });

    await withFixedTime(quietAt, async () => {
      const event = await outcomeEvent(activityId, 'no_show');
      await completedSubscriber(db, () => quietAt)?.(event);
    });

    expect(await db.select().from(schema.tokenUsage)).toEqual([]);
    expect(await outboundMessages(db)).toEqual([]);
    const scheduled = await dueRows(db);
    expect(scheduled).toHaveLength(1);
    const nextSendable = new Date('2026-12-19T15:00:00.000Z');
    expect(scheduled[0]!.availableAt.toISOString()).toBe(nextSendable.toISOString());
    expect(scheduled[0]!.envelope.data).toMatchObject({
      lead_id: seeded.leadId,
      purpose: 'rebook',
      step: 0,
      activity_id: activityId,
    });

    await withFixedTime(nextSendable, async () => {
      await dueSubscriber(db, () => nextSendable)?.(scheduled[0]!.envelope);
    });

    const outbound = await outboundMessages(db);
    expect(outbound).toHaveLength(1);
    expect(outbound[0]).toMatchObject({ status: 'queued', category: 'rebook' });
    const requested = (await db.select().from(schema.outbox))
      .filter((row) => row.type === 'temari.message.delivery_requested.v1');
    expect(requested).toHaveLength(1);
    expect(requested[0]?.envelope.data).toMatchObject({
      message_id: outbound[0]!.id,
      category: 'rebook',
      activity_id: activityId,
    });
    const usage = await db.select().from(schema.tokenUsage);
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ accountId: ACCOUNT, inputTokens: 10, outputTokens: 6 });
  });

  it('skips without throwing when the account has no chat model', async () => {
    const seeded = await seed(db);
    const activityId = await seedAppointment(db, seeded.leadId, { startsAt });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      await withFixedTime(at, async () => {
        const event = await outcomeEvent(activityId, 'no_show');
        const subscriber = assistantSubscribers({
          db, modelFor: async () => null, now: () => at,
        })['temari.appointment.completed.v1']?.[0];
        await expect(subscriber?.(event)).resolves.toBeUndefined();
      });
    } finally {
      log.mockRestore();
    }

    expect(await outboundMessages(db)).toEqual([]);
    expect(await db.select().from(schema.tokenUsage)).toEqual([]);
    expect(await dueRows(db)).toEqual([]);
  });
});

describe('assistant resume trigger', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
  });

  function resumedEvent(
    leadId: string,
    cause: 'resume' | 'no_show' = 'resume',
  ): EventEnvelope {
    return EventEnvelope.parse({
      specversion: '1.0',
      id: newId(),
      type: 'temari.lead.assistant_resumed.v1',
      source: `temari/accounts/${ACCOUNT}`,
      subject: `lead/${leadId}`,
      time: new Date().toISOString(),
      data: { lead_id: leadId, ref_source: null, ref_id: null, cause },
      temariactor: { type: 'api_key', id: 'test_key' },
      temaricorrelation: 'cmd_resume',
    });
  }

  function resumeSubscriber(db: Db, model = firstContactModel()) {
    return assistantSubscribers({
      db, model, modelId: 'mock-model', now: TEN_AM_MX,
    })['temari.lead.assistant_resumed.v1']?.[0];
  }

  it('answers a still-unanswered newest inbound after a human resume', async () => {
    const seeded = await seed(db, { assistantState: 'handoff' });
    await executeCommand(db, 'lead.assistant_resume', {
      lead_id: seeded.leadId,
    }, {
      accountId: ACCOUNT,
      actor: { type: 'api_key', id: 'test_key' },
      scopes: ['leads:write'],
      correlationId: 'resume',
    });
    const event = (await db.select().from(schema.outbox))
      .find((row) => row.type === 'temari.lead.assistant_resumed.v1')!.envelope;

    await resumeSubscriber(db)?.(event);

    const outbound = await outboundMessages(db);
    expect(outbound).toHaveLength(1);
    expect(outbound[0]).toMatchObject({
      body: 'Hola, ¿en qué zona buscas?',
      status: 'queued',
      category: 'reply',
    });
    expect((await db.select().from(schema.leads))[0]?.assistantState).toBe('active');
  });

  it('delivers one answer for two resumes or a retried resume event', async () => {
    const seeded = await seed(db, { assistantState: 'handoff' });
    const resume = () => executeCommand(db, 'lead.assistant_resume', {
      lead_id: seeded.leadId,
    }, {
      accountId: ACCOUNT,
      actor: { type: 'api_key', id: 'test_key' },
      scopes: ['leads:write'],
      correlationId: 'resume',
    });
    await resume();
    await resume();
    const events = (await db.select().from(schema.outbox))
      .filter((row) => row.type === 'temari.lead.assistant_resumed.v1');
    expect(events).toHaveLength(1);

    const subscriber = resumeSubscriber(db);
    await subscriber?.(events[0]!.envelope);
    await subscriber?.(events[0]!.envelope);

    expect(await outboundMessages(db)).toHaveLength(1);
    expect(await db.select().from(schema.tokenUsage)).toHaveLength(1);
  });

  it('does nothing when the newest inbound is already answered', async () => {
    const seeded = await seed(db, { assistantState: 'handoff' });
    await db.insert(schema.messages).values({
      id: newId(),
      accountId: ACCOUNT,
      conversationId: seeded.conversationId,
      direction: 'outbound',
      body: 'Ya le contesté',
      status: 'sent',
      sentBy: { type: 'api_key', id: 'broker' },
      meta: { reply_to_message_id: seeded.messageId },
      createdAt: new Date('2026-12-17T16:00:00.000Z'),
    });

    await resumeSubscriber(db)?.(resumedEvent(seeded.leadId));

    expect(await outboundMessages(db)).toHaveLength(1);
    expect(await db.select().from(schema.tokenUsage)).toEqual([]);
  });

  it('lead.opt_in starts no reply run', async () => {
    const seeded = await seed(db, { assistantState: 'opted_out' });
    await executeCommand(db, 'lead.opt_in', {
      lead_id: seeded.leadId,
      reason: 'pidió volver a recibir mensajes',
    }, {
      accountId: ACCOUNT,
      actor: { type: 'api_key', id: 'test_key' },
      scopes: ['leads:write'],
      correlationId: 'opt_in',
    });

    const assistant = assistantSubscribers({
      db, model: firstContactModel(), modelId: 'mock-model', now: TEN_AM_MX,
    });
    expect(assistant['temari.lead.opted_in.v1']).toBeUndefined();
    expect((await db.select().from(schema.outbox))
      .filter((row) => row.type === 'temari.lead.assistant_resumed.v1')).toEqual([]);
    expect(await outboundMessages(db)).toEqual([]);
    expect(await db.select().from(schema.tokenUsage)).toEqual([]);
  });

  it('sends the fixed handoff line at the turn budget and starts no follow-up chain', async () => {
    const seeded = await seed(db);
    await db.insert(schema.messages).values(Array.from({ length: 20 }, (_, index) => ({
      id: newId(),
      accountId: ACCOUNT,
      conversationId: seeded.conversationId,
      direction: 'outbound' as const,
      body: 'Mensaje anterior',
      status: 'sent',
      sentBy: { type: 'assistant' as const, id: 'assistant' },
      createdAt: new Date(new Date('2026-12-17T15:00:00.000Z').getTime() - index * 60_000),
    })));

    await messageSubscriber(db, TEN_AM_MX)?.(received(
      seeded.leadId, seeded.conversationId, seeded.messageId,
    ));

    const outbound = await outboundMessages(db);
    const line = outbound.find((message) => message.category === 'handoff');
    expect(line).toMatchObject({
      body: 'Un agente te contactará.',
      status: 'queued',
    });
    expect(outbound).toHaveLength(21);
    expect(await db.select().from(schema.tokenUsage)).toEqual([]);
    expect(await dueRows(db)).toEqual([]);
    const handoff = (await db.select().from(schema.outbox))
      .find((row) => row.type === 'temari.lead.handed_off.v1');
    expect(handoff?.envelope.data).toMatchObject({ reason: 'turn budget' });
  });

  it('does not answer a trashed lead on resume', async () => {
    const seeded = await seed(db, { assistantState: 'handoff' });
    await db.update(schema.leads)
      .set({ stage: 'trash' })
      .where(eq(schema.leads.id, seeded.leadId));
    await executeCommand(db, 'lead.assistant_resume', {
      lead_id: seeded.leadId,
    }, {
      accountId: ACCOUNT,
      actor: { type: 'api_key', id: 'test_key' },
      scopes: ['leads:write'],
      correlationId: 'resume',
    });
    const event = (await db.select().from(schema.outbox))
      .find((row) => row.type === 'temari.lead.assistant_resumed.v1')!.envelope;

    await resumeSubscriber(db)?.(event);

    expect(await outboundMessages(db)).toEqual([]);
    expect(await db.select().from(schema.tokenUsage)).toEqual([]);
  });

  it('does nothing when a human answered the newest inbound after it', async () => {
    const seeded = await seed(db, { assistantState: 'handoff' });
    await db.insert(schema.messages).values({
      id: newId(),
      accountId: ACCOUNT,
      conversationId: seeded.conversationId,
      direction: 'outbound',
      body: 'Yo le contesto',
      status: 'sent',
      sentBy: { type: 'api_key', id: 'broker' },
      createdAt: new Date('2026-12-17T16:00:00.000Z'),
    });

    await resumeSubscriber(db)?.(resumedEvent(seeded.leadId));

    expect(await outboundMessages(db)).toHaveLength(1);
    expect(await db.select().from(schema.tokenUsage)).toEqual([]);
  });

  it('ignores assistant_resumed caused by a no_show outcome', async () => {
    const seeded = await seed(db);
    await resumeSubscriber(db)?.(resumedEvent(seeded.leadId, 'no_show'));

    expect(await outboundMessages(db)).toEqual([]);
    expect(await db.select().from(schema.tokenUsage)).toEqual([]);
  });

  it('retries a handoff after the budget line was stored without doubling the line or chaining', async () => {
    const seeded = await seed(db);
    await db.insert(schema.messages).values(Array.from({ length: 20 }, (_, index) => ({
      id: newId(),
      accountId: ACCOUNT,
      conversationId: seeded.conversationId,
      direction: 'outbound' as const,
      body: 'Mensaje anterior',
      status: 'sent',
      sentBy: { type: 'assistant' as const, id: 'assistant' },
      createdAt: new Date(new Date('2026-12-17T15:00:00.000Z').getTime() - index * 60_000),
    })));
    const defaults = createDefaultHandlers({ secretsKey: process.env.SECRETS_KEY ?? '' });
    let failHandoff = true;
    const handlers = {
      ...defaults,
      'lead.handoff': async (
        tx: Parameters<typeof defaults['lead.handoff']>[0],
        input: unknown,
        ctx: Parameters<typeof defaults['lead.handoff']>[2],
      ) => {
        const result = await defaults['lead.handoff'](tx, input, ctx);
        if (failHandoff) {
          failHandoff = false;
          throw new Error('handoff down');
        }
        return result;
      },
    };
    const subscriber = assistantSubscribers({
      db, model: firstContactModel(), modelId: 'mock-model', now: TEN_AM_MX, handlers,
    })['temari.message.received.v1']?.at(-1);
    const envelope = received(seeded.leadId, seeded.conversationId, seeded.messageId);

    await expect(subscriber?.(envelope)).rejects.toThrow('handoff down');
    await subscriber?.(envelope);

    const [lead] = await db.select().from(schema.leads);
    expect(lead?.assistantState).toBe('handoff');
    const outbound = await outboundMessages(db);
    expect(outbound.filter((message) => message.category === 'handoff')).toHaveLength(1);
    expect(await dueRows(db)).toEqual([]);
    expect((await db.select().from(schema.outbox))
      .filter((row) => row.type === 'temari.lead.handed_off.v1')).toHaveLength(1);
  });

  it('skips a due follow-up when the lead is in handoff', async () => {
    const seeded = await seedAwaitingFollowUp(db);
    await db.update(schema.leads)
      .set({ assistantState: 'handoff' })
      .where(eq(schema.leads.id, seeded.leadId));
    const atDay1 = () => new Date('2026-12-18T16:00:00.000Z');

    await dueSubscriber(db, atDay1)?.(dueEvent(seeded.leadId, {
      purpose: 'follow_up',
      step: 0,
      silenceFrom: SILENCE_FROM,
      afterMessageId: seeded.replyId,
    }));

    expect(await db.select().from(schema.tokenUsage)).toEqual([]);
    expect(await outboundMessages(db)).toHaveLength(1);
  });
});

describe('first contact while the lead is waiting (ITER-5)', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
  });

  /** Deferred first contacts only; a sent first message also schedules follow-up rows. */
  async function deferredFirstContacts(database: Db) {
    return (await dueRows(database)).filter((row) =>
      (row.envelope.data as { purpose?: string }).purpose === 'first_contact');
  }

  /** An ingested event stamped at `at`, carrying lead_waiting. */
  function waitingIngest(leadId: string, at: Date, leadWaiting: boolean): EventEnvelope {
    const event = ingested(leadId);
    return { ...event, time: at.toISOString(), data: { ...(event.data as object), lead_waiting: leadWaiting } };
  }

  it('answers a waiting lead at 23:00 local at once', async () => {
    const leadId = await seedNewLead(db, { firstContact: 'auto' });
    const at2300 = new Date('2026-12-18T05:00:00.000Z');
    await firstContact(db, () => at2300)?.(waitingIngest(leadId, at2300, true));

    expect(await db.select().from(schema.messages)).toHaveLength(1);
    expect(await deferredFirstContacts(db)).toEqual([]);
  });

  it('waits for the morning when the waiting event is 11 minutes old', async () => {
    const leadId = await seedNewLead(db, { firstContact: 'auto' });
    await pinOldGate(db, leadId);
    const at2300 = new Date('2026-12-18T05:00:00.000Z');
    const eleven = new Date(at2300.getTime() - 11 * 60_000);
    await firstContact(db, () => at2300)?.(waitingIngest(leadId, eleven, true));

    expect(await db.select().from(schema.messages)).toEqual([]);
    expect(await deferredFirstContacts(db)).toHaveLength(1);
  });

  it('waits for the morning when the lead is not waiting', async () => {
    const leadId = await seedNewLead(db, { firstContact: 'auto' });
    await pinOldGate(db, leadId);
    const at2300 = new Date('2026-12-18T05:00:00.000Z');
    await firstContact(db, () => at2300)?.(waitingIngest(leadId, at2300, false));

    expect(await db.select().from(schema.messages)).toEqual([]);
    expect(await deferredFirstContacts(db)).toHaveLength(1);
  });
});

describe('online meeting reminder', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
  });

  /** An online meeting, Sunday 20 December 11:00 in Mexico City, with an optional link. */
  async function seedOnlineMeeting(leadId: string, meetingUrl: string | null): Promise<{ activityId: string; startsAt: Date }> {
    const activityId = newId();
    const startsAt = new Date('2026-12-20T17:00:00.000Z');
    await db.insert(schema.activities).values({
      id: activityId,
      accountId: ACCOUNT,
      leadId,
      kind: 'appointment',
      mode: 'online',
      meetingUrl,
      status: 'scheduled',
      startsAt,
      endsAt: new Date(startsAt.getTime() + 3_600_000),
      createdBy: { type: 'api_key', id: 'test_key' },
    });
    return { activityId, startsAt };
  }

  async function remind(leadId: string, activityId: string, startsAt: Date): Promise<string | undefined> {
    await dueSubscriber(db, () => new Date('2026-12-19T16:00:00.000Z'))?.(dueEvent(leadId, {
      purpose: 'visit_reminder', startsAt: startsAt.toISOString(), step: 0, activityId,
    }));
    return (await outboundMessages(db))[0]?.body;
  }

  it('adds the meeting link in Spanish when the meeting has one', async () => {
    const seeded = await seed(db);
    const { activityId, startsAt } = await seedOnlineMeeting(seeded.leadId, 'https://meet.example.com/abc');
    expect(await remind(seeded.leadId, activityId, startsAt)).toMatch(
      /^Hola, te recordamos tu reunión en línea de mañana, .* a las 11:00\. Si necesitas cambiarla, respóndenos por aquí\.\nEntra aquí:\nhttps:\/\/meet\.example\.com\/abc$/,
    );
  });

  it('sends no link line in Spanish when the meeting has none', async () => {
    const seeded = await seed(db);
    const { activityId, startsAt } = await seedOnlineMeeting(seeded.leadId, null);
    const body = await remind(seeded.leadId, activityId, startsAt);
    expect(body).toMatch(/^Hola, te recordamos tu reunión en línea de mañana, .* a las 11:00\. Si necesitas cambiarla, respóndenos por aquí\.$/);
    expect(body).not.toContain('Entra aquí');
  });

  it('adds the meeting link in English', async () => {
    const seeded = await seed(db);
    await db.update(schema.messages).set({ body: 'Hi, can we do an online meeting?' })
      .where(eq(schema.messages.direction, 'inbound'));
    const { activityId, startsAt } = await seedOnlineMeeting(seeded.leadId, 'https://meet.example.com/abc');
    expect(await remind(seeded.leadId, activityId, startsAt)).toMatch(
      /^Hi, a reminder of your online meeting tomorrow, .* at 11:00\. If you need to change it, reply here\.\nJoin here:\nhttps:\/\/meet\.example\.com\/abc$/,
    );
  });
});

describe('handoff check', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
  });

  function handedOff(leadId: string, time: string, reason = 'cliente pide agente'): EventEnvelope {
    return EventEnvelope.parse({
      specversion: '1.0',
      id: newId(),
      type: 'temari.lead.handed_off.v1',
      source: `temari/accounts/${ACCOUNT}`,
      subject: `lead/${leadId}`,
      time,
      data: {
        lead_id: leadId, ref_source: null, ref_id: null, reason, note: null, repeat: false, tags: [], open_questions: [],
      },
      temariactor: { type: 'system', id: 'test_runner' },
      temaricorrelation: 'cmd_test',
    });
  }

  function checkDue(leadId: string, handedOffAt: string): EventEnvelope {
    return EventEnvelope.parse({
      specversion: '1.0',
      id: newId(),
      type: 'temari.assistant.due.v1',
      source: `temari/accounts/${ACCOUNT}`,
      subject: `lead/${leadId}`,
      time: new Date().toISOString(),
      data: {
        lead_id: leadId,
        purpose: 'handoff_check',
        step: 0,
        handed_off_at: handedOffAt,
        handoff_reason: 'cliente pide agente',
      },
      temariactor: { type: 'system', id: 'test_runner' },
      temaricorrelation: 'cmd_test',
    });
  }

  function handoffSubscriber(now: () => Date) {
    return assistantSubscribers({ db, now })['temari.lead.handed_off.v1']?.[0];
  }

  async function checkRows(type: string, purpose?: string) {
    return (await db.select().from(schema.outbox))
      .filter((row) => row.type === type
        && (purpose === undefined || (row.envelope.data as { purpose?: string }).purpose === purpose));
  }

  it('schedules one check an hour after an unanswered handoff, once per event', async () => {
    const leadId = await seedNewLead(db, { assistantState: 'handoff' });
    const event = handedOff(leadId, '2026-12-17T16:00:00.000Z');
    await handoffSubscriber(() => new Date('2026-12-17T16:00:00.000Z'))?.(event);
    await handoffSubscriber(() => new Date('2026-12-17T16:00:00.000Z'))?.(event);

    const rows = await checkRows('temari.assistant.due.v1', 'handoff_check');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.availableAt.toISOString()).toBe('2026-12-17T17:00:00.000Z');
  });

  it('waits for the next team opening when the handoff falls outside hours', async () => {
    const leadId = await seedNewLead(db, { assistantState: 'handoff' });
    await executeCommand(db, 'availability.set', {
      timezone: 'America/Mexico_City',
      slots: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, start_minute: 540, end_minute: 1080 })),
    }, {
      accountId: ACCOUNT,
      actor: { type: 'api_key', id: 'test_key' },
      correlationId: 'handoff_check_hours',
      scopes: ['leads:write'],
    });
    // Saturday 10:00 in Mexico City: the team opens Monday at 09:00 (15:00Z).
    await handoffSubscriber(() => new Date('2026-12-19T16:00:00.000Z'))?.(
      handedOff(leadId, '2026-12-19T16:00:00.000Z'),
    );

    const [row] = await checkRows('temari.assistant.due.v1', 'handoff_check');
    expect(row?.availableAt.toISOString()).toBe('2026-12-21T16:00:00.000Z');
  });

  it('schedules nothing for a human reply, a repeat or a handoff with no account', async () => {
    const leadId = await seedNewLead(db, { assistantState: 'handoff' });
    const now = () => new Date('2026-12-17T16:00:00.000Z');
    await handoffSubscriber(now)?.(handedOff(leadId, '2026-12-17T16:00:00.000Z', 'human replied'));
    expect(await checkRows('temari.assistant.due.v1', 'handoff_check')).toEqual([]);
  });

  it('emits the unanswered event when the check is due, and only once', async () => {
    const leadId = await seedNewLead(db, { assistantState: 'handoff' });
    const due = checkDue(leadId, '2026-12-17T16:00:00.000Z');
    const subscriber = dueSubscriber(db, () => new Date('2026-12-17T17:00:00.000Z'));
    await subscriber?.(due);
    await subscriber?.(due);

    const rows = await checkRows('temari.lead.handoff_unanswered.v1');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.envelope.data).toMatchObject({
      lead_id: leadId,
      reason: 'cliente pide agente',
      handed_off_at: '2026-12-17T16:00:00.000Z',
    });
  });
});

describe('edit of an answered message (ITER-29)', () => {
  const EDITED_AT = '2026-12-17T15:30:00.000Z';

  type EditSeed = Seed & { version: number };

  /**
   * A chat the assistant answered, whose lead message was then edited: `previous` holds the
   * replaced texts, oldest first, and the current text is `text`.
   */
  async function seedEditedChat(db: Db, options: {
    previous: string[];
    text: string;
    answered?: boolean;
    assistantState?: string;
    listening?: boolean;
    optOut?: boolean;
    extraOutbound?: number;
  }): Promise<EditSeed> {
    const seeded = await seed(db, {
      ...(options.assistantState === undefined ? {} : { assistantState: options.assistantState }),
      messageCreatedAt: new Date('2026-12-17T15:00:00.000Z'),
    });
    await db.update(schema.leads).set({ name: 'Ana Lopes' }).where(eq(schema.leads.id, seeded.leadId));
    await db.update(schema.messages).set({
      body: options.text,
      versions: options.previous.map((body) => ({ body, at: EDITED_AT })),
    }).where(eq(schema.messages.id, seeded.messageId));
    await db.update(schema.conversations).set({
      leadEditedAt: new Date(EDITED_AT),
      ...(options.listening === true ? { listening: true } : {}),
      ...(options.optOut === true ? { optOutRequestedAt: new Date('2026-12-17T15:20:00.000Z') } : {}),
    }).where(eq(schema.conversations.id, seeded.conversationId));
    if (options.answered !== false) {
      await db.insert(schema.messages).values({
        id: newId(), accountId: ACCOUNT, conversationId: seeded.conversationId, direction: 'outbound',
        body: 'Hola, ¿en qué zona buscas?', status: 'sent', sentBy: { type: 'assistant', id: 'assistant' },
        createdAt: new Date('2026-12-17T15:10:00.000Z'),
        meta: { reply_to_message_id: seeded.messageId },
      });
    }
    for (let index = 0; index < (options.extraOutbound ?? 0); index += 1) {
      await db.insert(schema.messages).values({
        id: newId(), accountId: ACCOUNT, conversationId: seeded.conversationId, direction: 'outbound',
        body: `Mensaje ${index}`, status: 'sent', sentBy: { type: 'assistant', id: 'assistant' },
        createdAt: new Date(`2026-12-17T15:40:${String(index % 60).padStart(2, '0')}.000Z`),
      });
    }
    return { ...seeded, version: options.previous.length + 1 };
  }

  function editedEvent(seeded: EditSeed, overrides: { direction?: 'inbound' | 'outbound'; logged?: boolean; version?: number } = {}): EventEnvelope {
    return EventEnvelope.parse({
      specversion: '1.0',
      id: newId(),
      type: 'temari.message.edited.v1',
      source: `temari/accounts/${ACCOUNT}`,
      subject: `lead/${seeded.leadId}`,
      time: new Date().toISOString(),
      data: {
        lead_id: seeded.leadId,
        conversation_id: seeded.conversationId,
        message_id: seeded.messageId,
        direction: overrides.direction ?? 'inbound',
        logged: overrides.logged ?? false,
        version: overrides.version ?? seeded.version,
        ref_source: null,
        ref_id: null,
      },
      temariactor: { type: 'system', id: 'test_runner' },
      temaricorrelation: 'cmd_test',
    });
  }

  /** A decision model that answers the edit question with `answer`, or fails; other questions get "other". */
  function gateDecision(answer: 'nothing' | 'save' | 'reply' | 'fail') {
    let calls = 0;
    const sent: string[] = [];
    const model = new Experimental_DecisionMockModelV4({
      doDecide: async (callOptions) => {
        const questions = callOptions.questions as Record<string, unknown>;
        const gate = Object.hasOwn(questions, 'edit');
        if (gate) {
          calls += 1;
          sent.push(JSON.stringify(callOptions));
          if (answer === 'fail') throw new Error('gate unavailable');
        }
        const answers: Record<string, { type: 'choice'; choice: string; probabilities: Record<string, number> }> = gate
          ? { edit: {
            type: 'choice', choice: answer,
            probabilities: Object.fromEntries(['nothing', 'save', 'reply'].map((key) => [key, key === answer ? 1 : 0])),
          } }
          : { topic: { type: 'choice', choice: 'other', probabilities: { other: 1 } } };
        return { answers, usage: { inputTokens: 7, outputTokens: 3 }, warnings: [] };
      },
    });
    return { model, calls: () => calls, sent: () => sent.join('\n') };
  }

  /** A chat model that answers each step in turn; a gate call (structured, chat-only) gets its JSON answer. */
  function chatSteps(steps: Array<{ text?: string; alert?: string; save?: string }>, gateAnswer?: string) {
    const seen: string[] = [];
    const remaining = [...steps];
    const model = new MockLanguageModelV4({
      modelId: 'mock-model',
      doGenerate: async (options) => {
        const prompt = JSON.stringify(options.prompt);
        if (prompt.includes('Answer every question')) {
          seen.push(`gate:${prompt}`);
          return stepText(JSON.stringify({ edit: gateAnswer ?? 'nothing' }));
        }
        seen.push(prompt);
        const step = remaining.shift();
        if (!step) throw new Error('unexpected extra model step');
        if (step.alert !== undefined) return stepCall('alert_human', { note: step.alert });
        if (step.save !== undefined) return stepCall('save_contact', { name: step.save });
        return stepText(step.text ?? '');
      },
    });
    return { model, seen };
  }

  function stepText(text: string) {
    return {
      content: [{ type: 'text' as const, text }],
      finishReason: { unified: 'stop' as const, raw: 'stop' },
      usage: {
        inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 6, text: 6, reasoning: 0 },
      },
      warnings: [],
    };
  }

  function stepCall(name: string, input: object) {
    return {
      content: [{ type: 'tool-call' as const, toolCallId: `call-${name}`, toolName: name, input: JSON.stringify(input) }],
      finishReason: { unified: 'tool-calls' as const, raw: 'tool_calls' },
      usage: {
        inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 6, text: 6, reasoning: 0 },
      },
      warnings: [],
    };
  }

  function editSubscriber(db: Db, options: {
    decision?: ReturnType<typeof gateDecision>;
    chat: MockLanguageModelV4;
  }) {
    const clock = injectedClock(() => new Date());
    return createAssistantSubscribers({
      db,
      modelFor: async () => ({
        model: options.chat,
        modelId: 'mock-model',
        ...(options.decision === undefined ? {} : { decisionModel: options.decision.model }),
      }),
      now: clock.now,
      sleep: clock.sleep,
    })['temari.message.edited.v1']?.at(-1);
  }

  async function outboundBodies(db: Db): Promise<string[]> {
    return (await db.select().from(schema.messages))
      .filter((message) => message.direction === 'outbound')
      .map((message) => message.body);
  }

  it('reads an answered edit inside the window with the decision model', async () => {
    const db = await createTestDb();
    const seeded = await seedEditedChat(db, { previous: ['Me llamo Ana Lopes'], text: 'Me llamo Ana Lopez' });
    const decision = gateDecision('nothing');
    const chat = chatSteps([]);

    await editSubscriber(db, { decision, chat: chat.model })?.(editedEvent(seeded));

    expect(decision.calls()).toBe(1);
    expect(chat.seen).toHaveLength(0);
  });

  it.each([
    ['an outbound message', { direction: 'outbound' as const }, {}],
    ['a logged message', { logged: true }, {}],
    ['an older version than the message has', { version: 2 }, { previous: ['Me llamo Ana Lopes', 'Me llamo Ana Lo'] }],
    ['a pending opt-out', {}, { optOut: true }],
    ['a paused lead', {}, { assistantState: 'paused' }],
    ['a newest inbound not answered yet', {}, { answered: false }],
    ['a message outside the context window', {}, { extraOutbound: 25 }],
  ])('stops with no decision and no model call for %s', async (_name, overrides, seedOptions) => {
    const db = await createTestDb();
    const seeded = await seedEditedChat(db, {
      previous: ['Me llamo Ana Lopes'],
      text: 'Me llamo Ana Lopez',
      ...(seedOptions as object),
    });
    const before = await outboundBodies(db);
    const decision = gateDecision('reply');
    const chat = chatSteps([]);

    await editSubscriber(db, { decision, chat: chat.model })?.(editedEvent(seeded, overrides));

    expect(decision.calls()).toBe(0);
    expect(chat.seen).toHaveLength(0);
    expect(await outboundBodies(db)).toEqual(before);
  });

  it('an edit back to the text the answer saw starts no gate call', async () => {
    const db = await createTestDb();
    const seeded = await seedEditedChat(db, { previous: ['Lunes', 'Martes'], text: 'Lunes' });
    const decision = gateDecision('reply');
    const chat = chatSteps([{ text: 'No debería enviarse.' }]);

    await editSubscriber(db, { decision, chat: chat.model })?.(editedEvent(seeded));

    expect(decision.calls()).toBe(0);
    expect(chat.seen).toHaveLength(0);
    expect(await outboundBodies(db)).toHaveLength(1);
  });

  it('the gate and reply compare the text the answer saw, not the last replaced text', async () => {
    const db = await createTestDb();
    const seeded = await seedEditedChat(db, { previous: ['Lunes', 'Martes'], text: 'Martes corregido' });
    const decision = gateDecision('reply');
    const chat = chatSteps([{ text: 'Anotado.' }]);

    await editSubscriber(db, { decision, chat: chat.model })?.(editedEvent(seeded));

    expect(decision.calls()).toBe(1);
    expect(chat.seen[0]).toContain('Texto anterior: «Lunes»');
  });

  it('gate nothing starts no run', async () => {
    const db = await createTestDb();
    const seeded = await seedEditedChat(db, { previous: ['Hola'], text: 'Holaa' });
    const decision = gateDecision('nothing');
    const chat = chatSteps([]);

    await editSubscriber(db, { decision, chat: chat.model })?.(editedEvent(seeded));

    expect(decision.calls()).toBe(1);
    expect(chat.seen).toHaveLength(0);
    expect(await outboundBodies(db)).toHaveLength(1);
  });

  it('gate save stores the corrected name through the tools and sends nothing', async () => {
    const db = await createTestDb();
    const seeded = await seedEditedChat(db, { previous: ['Me llamo Ana Lopes'], text: 'Me llamo Ana Lopez' });
    const decision = gateDecision('save');
    const chat = chatSteps([{ save: 'Ana Lopez' }, { text: 'Gracias, ya quedó corregido.' }]);

    await editSubscriber(db, { decision, chat: chat.model })?.(editedEvent(seeded));

    expect(decision.calls()).toBe(1);
    expect(chat.seen).toHaveLength(2);
    expect((await db.select().from(schema.leads))[0]?.name).toBe('Ana Lopez');
    expect(await outboundBodies(db)).toHaveLength(1);
  });

  it('gate reply sends one reply to the edited message', async () => {
    const db = await createTestDb();
    const seeded = await seedEditedChat(db, { previous: ['Nos vemos a las 2'], text: 'Nos vemos a las 3' });
    const decision = gateDecision('reply');
    const chat = chatSteps([{ text: 'Perfecto, anoto las 3.' }]);

    await editSubscriber(db, { decision, chat: chat.model })?.(editedEvent(seeded));

    expect(chat.seen).toHaveLength(1);
    const reply = (await db.select().from(schema.messages))
      .find((message) => message.body === 'Perfecto, anoto las 3.');
    expect(reply).toMatchObject({
      category: 'reply',
      meta: { reply_to_message_id: seeded.messageId },
    });
    expect(await outboundBodies(db)).toHaveLength(2);
  });

  it('two quick edits: the first event stops and the second answers the last text', async () => {
    const db = await createTestDb();
    const first = await seedEditedChat(db, { previous: ['Nos vemos a las 2'], text: 'Nos vemos a las 3' });
    // A second edit landed before either event was read.
    await db.update(schema.messages).set({
      body: 'Nos vemos a las 4',
      versions: [{ body: 'Nos vemos a las 2', at: EDITED_AT }, { body: 'Nos vemos a las 3', at: EDITED_AT }],
    }).where(eq(schema.messages.id, first.messageId));
    const decision = gateDecision('reply');
    const chat = chatSteps([{ text: 'Anotado a las 4.' }]);
    const subscriber = editSubscriber(db, { decision, chat: chat.model });

    await subscriber?.(editedEvent(first, { version: 2 }));
    expect(decision.calls()).toBe(0);
    await subscriber?.(editedEvent(first, { version: 3 }));

    expect(decision.calls()).toBe(1);
    expect(chat.seen).toHaveLength(1);
    expect(chat.seen[0]).toContain('Texto nuevo: «Nos vemos a las 4»');
    expect(await outboundBodies(db)).toEqual(['Hola, ¿en qué zona buscas?', 'Anotado a las 4.']);
  });

  it('a redelivered edit sends no second reply', async () => {
    const db = await createTestDb();
    const seeded = await seedEditedChat(db, { previous: ['Nos vemos a las 2'], text: 'Nos vemos a las 3' });
    const decision = gateDecision('reply');
    const chat = chatSteps([{ text: 'Anotado.' }]);
    const subscriber = editSubscriber(db, { decision, chat: chat.model });
    const envelope = editedEvent(seeded);

    await subscriber?.(envelope);
    await subscriber?.(envelope);

    expect(chat.seen).toHaveLength(1);
    expect(await outboundBodies(db)).toHaveLength(2);
  });

  it('a failed gate call sends nothing and logs the failure; it never assumes a reply', async () => {
    const db = await createTestDb();
    const seeded = await seedEditedChat(db, { previous: ['Nos vemos a las 2'], text: 'Nos vemos a las 3' });
    const decision = gateDecision('fail');
    const chat = chatSteps([{ text: 'No debería enviarse.' }]);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      await editSubscriber(db, { decision, chat: chat.model })?.(editedEvent(seeded));
      expect(log).toHaveBeenCalledWith(expect.stringContaining('assistant_edit_gate_failed'));
    } finally {
      log.mockRestore();
    }

    expect(chat.seen).toHaveLength(0);
    expect(await outboundBodies(db)).toHaveLength(1);
  });

  it('a lead in handoff with listening gets the alert and no message to the lead', async () => {
    const db = await createTestDb();
    const seeded = await seedEditedChat(db, {
      previous: ['Me llamo Ana Lopes'],
      text: 'Me llamo Ana Lopez',
      assistantState: 'handoff',
      listening: true,
    });
    const decision = gateDecision('reply');
    const chat = chatSteps([{ alert: 'Cambió el nombre del lead; revisa el registro.' }]);

    await editSubscriber(db, { decision, chat: chat.model })?.(editedEvent(seeded));

    expect(chat.seen).toHaveLength(1);
    expect(await outboundBodies(db)).toHaveLength(1);
    const handoffs = await db.select().from(schema.outbox)
      .where(eq(schema.outbox.type, 'temari.lead.handed_off.v1'));
    expect(handoffs.map((row) => (row.envelope as { data: { reason: string } }).data.reason))
      .toEqual(['listening']);
  });

  it('a lead in handoff without listening gets nothing', async () => {
    const db = await createTestDb();
    const seeded = await seedEditedChat(db, {
      previous: ['Me llamo Ana Lopes'],
      text: 'Me llamo Ana Lopez',
      assistantState: 'handoff',
    });
    const decision = gateDecision('reply');
    const chat = chatSteps([]);

    await editSubscriber(db, { decision, chat: chat.model })?.(editedEvent(seeded));

    expect(decision.calls()).toBe(0);
    expect(chat.seen).toHaveLength(0);
  });

  it('without a decision model the chat model answers the gate and the reply follows', async () => {
    const db = await createTestDb();
    const seeded = await seedEditedChat(db, { previous: ['Nos vemos a las 2'], text: 'Nos vemos a las 3' });
    const chat = chatSteps([{ text: 'Perfecto, anoto las 3.' }], 'reply');

    await editSubscriber(db, { chat: chat.model })?.(editedEvent(seeded));

    expect(chat.seen.filter((prompt) => prompt.startsWith('gate:'))).toHaveLength(1);
    expect(await outboundBodies(db)).toContain('Perfecto, anoto las 3.');
  });

  it('ITER-30: asks the gate nothing and starts no run for an edit of a message the lead deleted', async () => {
    const db = await createTestDb();
    const seeded = await seedEditedChat(db, { previous: ['Hola'], text: 'Holaa' });
    await db.update(schema.messages).set({ deletedAt: new Date('2026-12-17T15:45:00.000Z') })
      .where(eq(schema.messages.id, seeded.messageId));
    const decision = gateDecision('reply');
    const chat = chatSteps([{ text: 'Anotado.' }]);

    await editSubscriber(db, { decision, chat: chat.model })?.(editedEvent(seeded));

    expect(decision.calls()).toBe(0);
    expect(chat.seen).toHaveLength(0);
    expect(await outboundBodies(db)).toHaveLength(1);
  });

  it('ITER-30: the gate reads no deleted message in its chat lines', async () => {
    const db = await createTestDb();
    const seeded = await seedEditedChat(db, { previous: ['Hola'], text: 'Holaa' });
    await db.insert(schema.messages).values({
      id: newId(), accountId: ACCOUNT, conversationId: seeded.conversationId, direction: 'inbound',
      channel: 'chat', body: 'Texto que el lead borró', status: 'received',
      sentBy: { type: 'system', id: 'lead' }, createdAt: new Date('2026-12-17T14:50:00.000Z'),
      deletedAt: new Date('2026-12-17T14:55:00.000Z'),
    });
    const decision = gateDecision('nothing');

    await editSubscriber(db, { decision, chat: chatSteps([]).model })?.(editedEvent(seeded));

    expect(decision.calls()).toBe(1);
    expect(decision.sent()).not.toContain('Texto que el lead borró');
    expect(decision.sent()).toContain('Holaa');
  });
});
