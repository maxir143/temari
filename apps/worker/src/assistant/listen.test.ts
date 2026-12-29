import { EventEnvelope, type CommandName } from '@temari/contracts';
import {
  CommandError, createDefaultHandlers, executeCommand, newId, type Db, type Handler,
} from '@temari/core';
import { createTestDb, schema } from '@temari/core/testing';
import { eq } from 'drizzle-orm';
import { MockLanguageModelV4, MockTranscriptionModelV4 } from 'ai/test';
import { describe, expect, it, vi } from 'vitest';
import { runListening } from './listen.ts';
import { createAssistantSubscribers } from './triggers.ts';

const ACCOUNT = '018f0000-0000-7000-8000-00000000000a';
const MODEL_ID = 'mock-model';
const OLD_START = '2030-01-15T10:00:00.000Z';
const OLD_END = '2030-01-15T11:00:00.000Z';
const NEW_START = '2030-01-16T17:00:00.000Z';
const PHONE = '+525512345678';

type Seed = {
  db: Db;
  leadId: string;
  conversationId: string;
  messageId: string;
  propertyId: string;
  activityId: string;
};

type SeedOptions = {
  assistantState?: string;
  listening?: boolean;
  optOut?: boolean;
  replyUntil?: Date;
  goal?: 'book_visit' | 'qualify_only' | 'qualify_then_handoff';
  body?: string;
};

async function seed(options: SeedOptions = {}): Promise<Seed> {
  const db = await createTestDb();
  await db.insert(schema.accounts).values({
    id: ACCOUNT,
    email: 'listen-broker@example.test',
    name: 'Test broker',
    country: 'MX',
    timezone: 'UTC',
  });
  const leadId = newId();
  await db.insert(schema.leads).values({
    id: leadId,
    accountId: ACCOUNT,
    name: 'Ana',
    assistantState: options.assistantState ?? 'handoff',
    ...(options.replyUntil ? { replyUntil: options.replyUntil } : {}),
  });
  await db.insert(schema.leadContacts).values({
    id: newId(), accountId: ACCOUNT, leadId, kind: 'phone', value: PHONE, isPrimary: true,
  });
  const conversationId = newId();
  await db.insert(schema.conversations).values({
    id: conversationId,
    accountId: ACCOUNT,
    leadId,
    channel: 'chat',
    listening: options.listening ?? true,
    ...(options.optOut ? { optOutRequestedAt: new Date() } : {}),
    assistantConfigId: null,
  });
  if (options.goal) {
    const configId = newId();
    await db.insert(schema.assistantConfigs).values({
      id: configId,
      accountId: ACCOUNT,
      version: 1,
      playbook: 'default',
      goal: options.goal,
      tone: null,
      requiredFields: ['budget', 'zone', 'timing', 'property_type'],
      handoffOn: [],
      pace: 'standard',
      scheduling: 'same_day',
      offers: 'three',
      followUp: 'standard',
      handoffMessageMode: 'off',
      handoffMessage: null,
      opener: 'assistant',
      offerScope: 'inventory',
      afterHandoff: 'listen',
      agentName: null,
      presentation: null,
      isActive: true,
      createdBy: { type: 'system', id: 'test' },
    });
    await db.update(schema.conversations).set({ assistantConfigId: configId })
      .where(eq(schema.conversations.id, conversationId));
  }
  const messageId = newId();
  await db.insert(schema.messages).values({
    id: messageId,
    accountId: ACCOUNT,
    conversationId,
    direction: 'inbound',
    channel: 'chat',
    body: options.body ?? 'Hola',
    status: 'received',
    sentBy: { type: 'system', id: 'lead' },
  });
  await db.insert(schema.agentAvailability).values(
    Array.from({ length: 7 }, (_, weekday) => ({
      id: newId(), accountId: ACCOUNT, weekday, startMinute: 0, endMinute: 1440, timezone: 'UTC',
    })),
  );
  const propertyId = newId();
  await db.insert(schema.properties).values({
    id: propertyId,
    accountId: ACCOUNT,
    kind: 'unit',
    use: 'residential',
    subtype: 'apartment',
    name: 'Depto Polanco',
    active: true,
  });
  const activityId = newId();
  await db.insert(schema.activities).values({
    id: activityId,
    accountId: ACCOUNT,
    leadId,
    propertyId,
    kind: 'appointment',
    status: 'scheduled',
    startsAt: new Date(OLD_START),
    endsAt: new Date(OLD_END),
    createdBy: { type: 'system', id: 'test' },
  });
  return { db, leadId, conversationId, messageId, propertyId, activityId };
}

function toolCall(name: string, input: object, id = `call-${name}`) {
  return {
    type: 'tool-call' as const,
    toolCallId: id,
    toolName: name,
    input: JSON.stringify(input),
  };
}

function toolStep(calls: ReturnType<typeof toolCall>[]) {
  return {
    content: calls,
    finishReason: { unified: 'tool-calls' as const, raw: 'tool_calls' },
    usage: {
      inputTokens: { total: 12, noCache: 12, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 5, text: 5, reasoning: 0 },
    },
    warnings: [],
  };
}

function textStep(text: string) {
  return {
    content: [{ type: 'text' as const, text }],
    finishReason: { unified: 'stop' as const, raw: 'stop' },
    usage: {
      inputTokens: { total: 12, noCache: 12, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 5, text: 5, reasoning: 0 },
    },
    warnings: [],
  };
}

function modelWith(...steps: Array<ReturnType<typeof toolStep> | ReturnType<typeof textStep>>) {
  const remaining = [...steps];
  return new MockLanguageModelV4({
    modelId: MODEL_ID,
    doGenerate: async () => {
      const step = remaining.shift();
      if (!step) throw new Error('unexpected extra model step');
      return step;
    },
  });
}

function jobFor(seedData: Seed, messageId = seedData.messageId) {
  return {
    accountId: ACCOUNT,
    leadId: seedData.leadId,
    messageId,
    correlationId: 'corr_listen',
  };
}

function toolResultFromPrompt(prompt: unknown, toolName: string): unknown {
  if (!Array.isArray(prompt)) return undefined;
  for (const message of prompt) {
    const content = (message as { content?: unknown }).content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if ((part as { type?: string }).type !== 'tool-result') continue;
      if ((part as { toolName?: string }).toolName !== toolName) continue;
      return (part as { output?: { value?: unknown } }).output?.value;
    }
  }
  return undefined;
}

async function outbound(db: Db) {
  return (await db.select().from(schema.messages))
    .filter((message) => message.direction === 'outbound');
}

async function events(db: Db, type: string) {
  return (await db.select().from(schema.outbox)).filter((row) => row.type === type);
}

async function activityOf(db: Db, activityId: string) {
  const [row] = await db.select().from(schema.activities)
    .where(eq(schema.activities.id, activityId));
  return row!;
}

describe('runListening', () => {
  it('does nothing for small talk: no outbound message, no event, no memory', async () => {
    const seeded = await seed({ body: 'Gracias, perfecto.' });
    const result = await runListening({
      db: seeded.db,
      model: modelWith(textStep('Ya agendé tu visita para el viernes. SECRETO')),
      modelId: MODEL_ID,
    }, jobFor(seeded));

    expect(result).toEqual({ status: 'listened' });
    expect(await outbound(seeded.db)).toEqual([]);
    expect(await seeded.db.select().from(schema.outbox)).toEqual([]);
    expect(await seeded.db.select().from(schema.conversationMemories)).toEqual([]);
    expect((await activityOf(seeded.db, seeded.activityId)).startsAt.toISOString()).toBe(OLD_START);
    const usage = await seeded.db.select().from(schema.tokenUsage);
    expect(usage[0]).toMatchObject({ accountId: ACCOUNT, inputTokens: 12, outputTokens: 5 });
  });

  it('golden: "¿lo pasamos al viernes a las 17:00?" with a free place moves the visit', async () => {
    const seeded = await seed({ body: '¿Lo pasamos al viernes a las 17:00?' });
    const model = modelWith(
      toolStep([toolCall('reschedule_appointment', {
        activity_id: seeded.activityId,
        requested_at: '2030-01-18T17:00',
      })]),
      textStep('Listo, te espero el viernes. SECRETO_NO_ENVIAR'),
    );

    const result = await runListening({
      db: seeded.db, model, modelId: MODEL_ID,
    }, jobFor(seeded));

    expect(result).toEqual({ status: 'listened' });
    const moved = await activityOf(seeded.db, seeded.activityId);
    expect(moved.startsAt.toISOString()).toBe('2030-01-18T17:00:00.000Z');
    expect(moved.endsAt?.toISOString()).toBe('2030-01-18T18:00:00.000Z');
    expect(moved.status).toBe('scheduled');

    const sent = await outbound(seeded.db);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      category: 'reply',
      status: 'queued',
      sentBy: { type: 'assistant', id: 'assistant' },
    });
    expect(sent[0]!.body).toMatch(/^Visita reagendada: .*17:00\.$/);
    expect(sent[0]!.body).not.toContain('SECRETO_NO_ENVIAR');

    const handedOff = await events(seeded.db, 'temari.lead.handed_off.v1');
    expect(handedOff).toHaveLength(1);
    const alert = handedOff[0]!.envelope.data as {
      reason: string; repeat: boolean; note: string;
    };
    expect(alert).toMatchObject({ reason: 'listening', repeat: true });
    expect(alert.note).toContain('Visita reagendada');
    expect(alert.note).toContain('10:00');
    expect(alert.note).toContain('17:00');
    expect(alert.note).toContain('Depto Polanco');
    expect(alert.note).toContain('Se avisó al lead.');
    expect(await events(seeded.db, 'temari.appointment.updated.v1')).toHaveLength(1);
  });

  it('cancels a clear cancellation with its fixed text and alert', async () => {
    const seeded = await seed({ body: 'Cancela la visita por favor, no puedo ir.' });
    const model = modelWith(
      toolStep([toolCall('cancel_appointment', { activity_id: seeded.activityId })]),
      textStep('Listo.'),
    );

    expect(await runListening({
      db: seeded.db, model, modelId: MODEL_ID,
    }, jobFor(seeded))).toEqual({ status: 'listened' });

    expect((await activityOf(seeded.db, seeded.activityId)).status).toBe('cancelled');
    const sent = await outbound(seeded.db);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toMatch(/^Visita cancelada: .*10:00\.$/);
    const alert = (await events(seeded.db, 'temari.lead.handed_off.v1'))[0]!.envelope.data as {
      note: string;
    };
    expect(alert.note).toContain('Visita cancelada');
    expect(alert.note).toContain('Depto Polanco');
    expect(alert.note).toContain('Se avisó al lead.');
  });

  it('sends the English confirmation to an English lead and keeps the human alert in Spanish', async () => {
    const seeded = await seed({ body: 'Hello, I need to move my visit' });
    const model = modelWith(
      toolStep([toolCall('reschedule_appointment', {
        activity_id: seeded.activityId,
        requested_at: '2030-01-18T17:00',
      })]),
      textStep('Done.'),
    );

    await runListening({ db: seeded.db, model, modelId: MODEL_ID }, jobFor(seeded));

    const sent = await outbound(seeded.db);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toBe('Visit rescheduled: Friday, January 18, 17:00.');
    const alert = (await events(seeded.db, 'temari.lead.handed_off.v1'))[0]!.envelope.data as {
      note: string;
    };
    expect(alert.note).toContain('Visita reagendada');
    expect(alert.note).toContain('Se avisó al lead.');
  });

  it('moves the visit and says the lead was not told when the send window is closed', async () => {
    const seeded = await seed({ replyUntil: new Date(Date.now() - 60_000) });
    const model = modelWith(
      toolStep([toolCall('reschedule_appointment', {
        activity_id: seeded.activityId,
        requested_at: '2030-01-16T17:00',
      })]),
      textStep('Listo.'),
    );

    await runListening({ db: seeded.db, model, modelId: MODEL_ID }, jobFor(seeded));

    expect((await activityOf(seeded.db, seeded.activityId)).startsAt.toISOString()).toBe(NEW_START);
    expect(await outbound(seeded.db)).toEqual([]);
    const withheld = await events(seeded.db, 'temari.message.withheld.v1');
    expect(withheld).toHaveLength(1);
    expect(withheld[0]!.envelope.data).toMatchObject({
      reason: 'window_closed',
      category: 'reply',
    });
    const alert = (await events(seeded.db, 'temari.lead.handed_off.v1'))[0]!.envelope.data as {
      note: string;
    };
    expect(alert.note).toContain('No se avisó al lead.');
    expect(alert.note).not.toContain('Se avisó al lead.');
  });

  it('keeps the move and says the lead was not told when the text is refused', async () => {
    const seeded = await seed();
    const handlers = {
      ...createDefaultHandlers({ secretsKey: process.env.SECRETS_KEY ?? '' }),
      'message.reply': async () => { throw new CommandError('forbidden', 'refused'); },
    } as Partial<Record<CommandName, Handler>>;
    const model = modelWith(
      toolStep([toolCall('reschedule_appointment', {
        activity_id: seeded.activityId,
        requested_at: '2030-01-16T17:00',
      })]),
      textStep('Listo.'),
    );

    await runListening({
      db: seeded.db, model, modelId: MODEL_ID, handlers,
    }, jobFor(seeded));

    expect((await activityOf(seeded.db, seeded.activityId)).startsAt.toISOString()).toBe(NEW_START);
    expect(await outbound(seeded.db)).toEqual([]);
    const alert = (await events(seeded.db, 'temari.lead.handed_off.v1'))[0]!.envelope.data as {
      note: string;
    };
    expect(alert.note).toContain('No se avisó al lead.');
  });

  it('rolls back the move when the transaction fails', async () => {
    const seeded = await seed();
    const handlers = {
      ...createDefaultHandlers({ secretsKey: process.env.SECRETS_KEY ?? '' }),
      'message.reply': async () => { throw new Error('boom'); },
    } as Partial<Record<CommandName, Handler>>;
    const model = modelWith(
      toolStep([toolCall('reschedule_appointment', {
        activity_id: seeded.activityId,
        requested_at: '2030-01-16T17:00',
      })]),
      textStep('Listo.'),
    );

    await expect(runListening({
      db: seeded.db, model, modelId: MODEL_ID, handlers,
    }, jobFor(seeded))).rejects.toThrow('boom');

    const unchanged = await activityOf(seeded.db, seeded.activityId);
    expect(unchanged.startsAt.toISOString()).toBe(OLD_START);
    expect(unchanged.status).toBe('scheduled');
    expect(await outbound(seeded.db)).toEqual([]);
    expect(await events(seeded.db, 'temari.lead.handed_off.v1')).toEqual([]);
  });

  it('sends and alerts nothing twice on a retried event', async () => {
    const seeded = await seed();
    const script = () => modelWith(
      toolStep([toolCall('reschedule_appointment', {
        activity_id: seeded.activityId,
        requested_at: '2030-01-16T17:00',
      })]),
      textStep('Listo.'),
    );

    await runListening({ db: seeded.db, model: script(), modelId: MODEL_ID }, jobFor(seeded));
    await runListening({ db: seeded.db, model: script(), modelId: MODEL_ID }, jobFor(seeded));

    expect((await activityOf(seeded.db, seeded.activityId)).startsAt.toISOString()).toBe(NEW_START);
    expect(await outbound(seeded.db)).toHaveLength(1);
    expect(await events(seeded.db, 'temari.lead.handed_off.v1')).toHaveLength(1);
    expect(await events(seeded.db, 'temari.appointment.updated.v1')).toHaveLength(1);
    expect(await events(seeded.db, 'temari.message.delivery_requested.v1')).toHaveLength(1);
  });

  it('runs once for a burst: skips an event that is not the newest inbound', async () => {
    const seeded = await seed();
    const newestId = newId();
    await seeded.db.insert(schema.messages).values({
      id: newestId,
      accountId: ACCOUNT,
      conversationId: seeded.conversationId,
      direction: 'inbound',
      channel: 'chat',
      body: 'Sigo esperando',
      status: 'received',
      sentBy: { type: 'system', id: 'lead' },
      createdAt: new Date(Date.now() + 1000),
    });
    let calls = 0;
    const model = new MockLanguageModelV4({
      modelId: MODEL_ID,
      doGenerate: async () => {
        calls += 1;
        return textStep('Nada que hacer.');
      },
    });

    const skipped = await runListening({
      db: seeded.db, model, modelId: MODEL_ID,
    }, jobFor(seeded, seeded.messageId));
    expect(skipped).toEqual({ status: 'skipped', reason: 'not newest inbound' });
    expect(calls).toBe(0);

    await runListening({
      db: seeded.db, model, modelId: MODEL_ID,
    }, jobFor(seeded, newestId));
    expect(calls).toBe(1);
  });

  it('an edit of an older message in handoff still reaches the listening run', async () => {
    const seeded = await seed({ assistantState: 'handoff' });
    await seeded.db.insert(schema.messages).values({
      id: newId(),
      accountId: ACCOUNT,
      conversationId: seeded.conversationId,
      direction: 'inbound',
      channel: 'chat',
      body: 'Sigo esperando',
      status: 'received',
      sentBy: { type: 'system', id: 'lead' },
      createdAt: new Date(Date.now() + 1000),
    });
    await seeded.db.update(schema.messages).set({
      body: 'Nos vemos el viernes',
      versions: [{ body: 'Nos vemos el jueves', at: new Date().toISOString() }],
    }).where(eq(schema.messages.id, seeded.messageId));
    let calls = 0;
    const model = new MockLanguageModelV4({
      modelId: MODEL_ID,
      doGenerate: async () => {
        calls += 1;
        return textStep('Nada que hacer.');
      },
    });

    const result = await runListening({ db: seeded.db, model, modelId: MODEL_ID }, {
      ...jobFor(seeded, seeded.messageId),
      edit: { version: 2, oldText: 'Nos vemos el jueves' },
    });

    expect(result).not.toEqual({ status: 'skipped', reason: 'not newest inbound' });
    expect(calls).toBe(1);
  });

  it.each([
    ['paused', { assistantState: 'paused' }],
    ['opted_out', { assistantState: 'opted_out' }],
    ['off', { listening: false }],
  ] as const)('makes no model call for a %s listening lead', async (_name, options) => {
    const seeded = await seed(options);
    let calls = 0;
    const model = new MockLanguageModelV4({
      modelId: MODEL_ID,
      doGenerate: async () => {
        calls += 1;
        return textStep('Nada.');
      },
    });

    await runListening({ db: seeded.db, model, modelId: MODEL_ID }, jobFor(seeded));
    expect(calls).toBe(0);
    expect(await outbound(seeded.db)).toEqual([]);
  });

  it('labels find_slots offers in the lead language', async () => {
    const offersFor = async (body: string) => {
      const seeded = await seed({ body });
      let slots: Array<{ label: string }> = [];
      let step = 0;
      const model = new MockLanguageModelV4({
        modelId: MODEL_ID,
        doGenerate: async ({ prompt }) => {
          step += 1;
          if (step === 1) return toolStep([toolCall('find_slots', {})]);
          slots = (toolResultFromPrompt(prompt, 'find_slots') as
            { slots?: Array<{ label: string }> } | undefined)?.slots ?? [];
          return textStep('Nada.');
        },
      });
      await runListening({ db: seeded.db, model, modelId: MODEL_ID }, jobFor(seeded));
      return slots;
    };

    const english = await offersFor('Hello, can I see a visit on Friday?');
    expect(english.length).toBeGreaterThan(0);
    expect(english[0]!.label).toMatch(/^[A-Z][a-z]+, [A-Z][a-z]+ \d{1,2}, \d{2}:\d{2}$/);

    const spanish = await offersFor('Hola, quiero una visita el viernes');
    expect(spanish.length).toBeGreaterThan(0);
    expect(spanish[0]!.label).toMatch(/^[a-záéíóúñ]+ \d{1,2} de [a-záéíóúñ]+, \d{2}:\d{2}$/u);
  });

  it('offers exactly the documented tools even with log entries and goal knob qualify_only', async () => {
    const seeded = await seed({ goal: 'qualify_only' });
    await seeded.db.insert(schema.leadLog).values({
      id: newId(),
      accountId: ACCOUNT,
      leadId: seeded.leadId,
      category: 'search',
      occurredAt: new Date(),
      summary: 'Buscó una casa en el portal.',
      createdBy: { type: 'system', id: 'test' },
    });
    let toolNames: string[] = [];
    const model = new MockLanguageModelV4({
      modelId: MODEL_ID,
      doGenerate: async (options) => {
        toolNames = (options.tools ?? [])
          .map((entry) => (entry as { name?: string }).name ?? '')
          .sort();
        return textStep('Nada.');
      },
    });

    await runListening({ db: seeded.db, model, modelId: MODEL_ID }, jobFor(seeded));

    expect(toolNames).toEqual([
      'alert_human',
      'cancel_appointment',
      'find_slots',
      'list_messages',
      'opt_out',
      'qualify',
      'reschedule_appointment',
      'search_messages',
      'tag_conversation',
    ]);
  });

  it('restricts tools to opt_out and alert_human when an opt-out is pending', async () => {
    const seeded = await seed({ optOut: true });
    let toolNames: string[] = [];
    const model = new MockLanguageModelV4({
      modelId: MODEL_ID,
      doGenerate: async (options) => {
        toolNames = (options.tools ?? [])
          .map((entry) => (entry as { name?: string }).name ?? '')
          .sort();
        return textStep('Nada.');
      },
    });

    await runListening({ db: seeded.db, model, modelId: MODEL_ID }, jobFor(seeded));

    expect(toolNames).toEqual(['alert_human', 'opt_out']);
  });

  it('alerts the human once per lead and UTC day when the 24 h inbound budget is exceeded', async () => {
    const seeded = await seed();
    for (let index = 0; index < 20; index += 1) {
      await seeded.db.insert(schema.messages).values({
        id: newId(),
        accountId: ACCOUNT,
        conversationId: seeded.conversationId,
        direction: 'inbound',
        channel: 'chat',
        body: `Mensaje ${index}`,
        status: 'received',
        sentBy: { type: 'system', id: 'lead' },
        createdAt: new Date(Date.now() - (index + 1) * 1000),
      });
    }
    let calls = 0;
    const model = new MockLanguageModelV4({
      modelId: MODEL_ID,
      doGenerate: async () => {
        calls += 1;
        return textStep('No debería llamarse.');
      },
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      await runListening({ db: seeded.db, model, modelId: MODEL_ID }, jobFor(seeded));
      await runListening({ db: seeded.db, model, modelId: MODEL_ID }, jobFor(seeded));
    } finally {
      log.mockRestore();
    }

    expect(calls).toBe(0);
    expect(await outbound(seeded.db)).toEqual([]);
    const alerts = await events(seeded.db, 'temari.lead.handed_off.v1');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.envelope.data).toMatchObject({
      reason: 'listening',
      repeat: true,
      note: 'Hay muchos mensajes hoy: dejé de revisar este chat.',
    });
  });

  it('refuses another lead visit', async () => {
    const seeded = await seed();
    const otherLeadId = newId();
    const otherActivityId = newId();
    await seeded.db.insert(schema.leads).values({
      id: otherLeadId, accountId: ACCOUNT, assistantState: 'handoff',
    });
    await seeded.db.insert(schema.activities).values({
      id: otherActivityId,
      accountId: ACCOUNT,
      leadId: otherLeadId,
      kind: 'appointment',
      status: 'scheduled',
      startsAt: new Date(OLD_START),
      endsAt: new Date(OLD_END),
      createdBy: { type: 'system', id: 'test' },
    });
    let toolResult: unknown;
    const model = new MockLanguageModelV4({
      modelId: MODEL_ID,
      doGenerate: async ({ prompt }) => {
        const seen = toolResultFromPrompt(prompt, 'reschedule_appointment');
        if (!seen) {
          return toolStep([toolCall('reschedule_appointment', {
            activity_id: otherActivityId,
            requested_at: '2030-01-16T17:00',
          })]);
        }
        toolResult = seen;
        return textStep('Listo.');
      },
    });

    await runListening({ db: seeded.db, model, modelId: MODEL_ID }, jobFor(seeded));

    expect(toolResult).toEqual({ ok: false, error: 'unknown_appointment' });
    expect((await activityOf(seeded.db, otherActivityId)).startsAt.toISOString()).toBe(OLD_START);
    expect((await activityOf(seeded.db, seeded.activityId)).startsAt.toISOString()).toBe(OLD_START);
    expect(await outbound(seeded.db)).toEqual([]);
    expect(await events(seeded.db, 'temari.lead.handed_off.v1')).toEqual([]);
  });

  it.each([
    ['complaint', 'queja'],
    ['legal', 'legal'],
  ] as const)('code alerts when the model newly tags %s and does not alert', async (tag, word) => {
    const seeded = await seed();
    const model = modelWith(
      toolStep([toolCall('tag_conversation', { tag })]),
      textStep('Marcado.'),
    );

    await runListening({ db: seeded.db, model, modelId: MODEL_ID }, jobFor(seeded));

    const [conversation] = await seeded.db.select().from(schema.conversations)
      .where(eq(schema.conversations.id, seeded.conversationId));
    expect(conversation?.tags).toEqual([tag]);
    const alerts = await events(seeded.db, 'temari.lead.handed_off.v1');
    expect(alerts).toHaveLength(1);
    const note = (alerts[0]!.envelope.data as { note: string }).note;
    expect(note.toLowerCase()).toContain(word);
    expect(await outbound(seeded.db)).toEqual([]);
  });

  it('qualify does not alert by itself', async () => {
    const seeded = await seed();
    const model = modelWith(
      toolStep([toolCall('qualify', { zone: 'Polanco' })]),
      textStep('Guardado.'),
    );

    await runListening({ db: seeded.db, model, modelId: MODEL_ID }, jobFor(seeded));

    const [lead] = await seeded.db.select().from(schema.leads)
      .where(eq(schema.leads.id, seeded.leadId));
    expect(lead?.qualification).toEqual({ zone: 'Polanco' });
    expect(await events(seeded.db, 'temari.lead.handed_off.v1')).toEqual([]);
    expect(await outbound(seeded.db)).toEqual([]);
  });

  it('writes nothing and ends skipped when a human resumes the assistant mid-run', async () => {
    const seeded = await seed();
    let calls = 0;
    const model = new MockLanguageModelV4({
      modelId: MODEL_ID,
      doGenerate: async () => {
        calls += 1;
        if (calls === 1) {
          await executeCommand(seeded.db, 'lead.assistant_resume', {
            lead_id: seeded.leadId,
          }, {
            accountId: ACCOUNT,
            actor: { type: 'api_key', id: 'test' },
            scopes: ['leads:write'],
            correlationId: 'resume_mid_run',
          });
          return toolStep([toolCall('reschedule_appointment', {
            activity_id: seeded.activityId,
            requested_at: '2030-01-16T17:00',
          })]);
        }
        return textStep('No debería seguir.');
      },
    });

    const result = await runListening({ db: seeded.db, model, modelId: MODEL_ID }, jobFor(seeded));

    expect(result).toEqual({ status: 'skipped', reason: 'not listening' });
    expect(calls).toBe(1);
    const [lead] = await seeded.db.select().from(schema.leads)
      .where(eq(schema.leads.id, seeded.leadId));
    expect(lead?.assistantState).toBe('active');
    expect((await activityOf(seeded.db, seeded.activityId)).startsAt.toISOString()).toBe(OLD_START);
    expect(await outbound(seeded.db)).toEqual([]);
    expect(await events(seeded.db, 'temari.lead.handed_off.v1')).toEqual([]);
  });

  it('writes nothing and ends skipped when listening is turned off mid-run', async () => {
    const seeded = await seed();
    let calls = 0;
    const model = new MockLanguageModelV4({
      modelId: MODEL_ID,
      doGenerate: async () => {
        calls += 1;
        if (calls === 1) {
          await executeCommand(seeded.db, 'conversation.listen_set', {
            lead_id: seeded.leadId, listening: false,
          }, {
            accountId: ACCOUNT,
            actor: { type: 'api_key', id: 'test' },
            scopes: ['leads:write'],
            correlationId: 'listen_off_mid_run',
          });
          return toolStep([toolCall('tag_conversation', { tag: 'complaint' })]);
        }
        return textStep('No debería seguir.');
      },
    });

    const result = await runListening({ db: seeded.db, model, modelId: MODEL_ID }, jobFor(seeded));

    expect(result).toEqual({ status: 'skipped', reason: 'not listening' });
    expect(calls).toBe(1);
    const [lead] = await seeded.db.select().from(schema.leads)
      .where(eq(schema.leads.id, seeded.leadId));
    expect(lead?.assistantState).toBe('handoff');
    const [conversation] = await seeded.db.select().from(schema.conversations)
      .where(eq(schema.conversations.id, seeded.conversationId));
    expect(conversation?.listening).toBe(false);
    expect(conversation?.tags).toEqual([]);
    expect(await outbound(seeded.db)).toEqual([]);
    expect(await events(seeded.db, 'temari.lead.handed_off.v1')).toEqual([]);
  });

  it('writes opt_out even when listening is turned off mid-run', async () => {
    const seeded = await seed();
    const model = new MockLanguageModelV4({
      modelId: MODEL_ID,
      doGenerate: async () => {
        await executeCommand(seeded.db, 'conversation.listen_set', {
          lead_id: seeded.leadId, listening: false,
        }, {
          accountId: ACCOUNT,
          actor: { type: 'api_key', id: 'test' },
          scopes: ['leads:write'],
          correlationId: 'opt_out_off_mid_run',
        });
        return toolStep([toolCall('opt_out', {})]);
      },
    });

    const result = await runListening({ db: seeded.db, model, modelId: MODEL_ID }, jobFor(seeded));

    expect(result).toEqual({ status: 'opted_out' });
    const [lead] = await seeded.db.select().from(schema.leads)
      .where(eq(schema.leads.id, seeded.leadId));
    expect(lead?.assistantState).toBe('opted_out');
    expect(await outbound(seeded.db)).toEqual([]);
    expect(await events(seeded.db, 'temari.lead.handed_off.v1')).toEqual([]);
  });

  it('sends one alert when move and alert_human run in one step', async () => {
    const seeded = await seed();
    const model = modelWith(toolStep([
      toolCall('reschedule_appointment', {
        activity_id: seeded.activityId,
        requested_at: '2030-01-16T17:00',
      }, 'call-move'),
      toolCall('alert_human', { note: 'Aviso extra.' }, 'call-alert'),
    ]));

    await runListening({ db: seeded.db, model, modelId: MODEL_ID }, jobFor(seeded));

    expect((await activityOf(seeded.db, seeded.activityId)).startsAt.toISOString()).toBe(NEW_START);
    expect(await outbound(seeded.db)).toHaveLength(1);
    const alerts = await events(seeded.db, 'temari.lead.handed_off.v1');
    expect(alerts).toHaveLength(1);
    expect((alerts[0]!.envelope.data as { note: string }).note).toContain('Visita reagendada');
  });

  it('runs only one move when the model calls two in one step', async () => {
    const seeded = await seed();
    const model = modelWith(toolStep([
      toolCall('reschedule_appointment', {
        activity_id: seeded.activityId,
        requested_at: '2030-01-16T17:00',
      }, 'call-move-1'),
      toolCall('reschedule_appointment', {
        activity_id: seeded.activityId,
        requested_at: '2030-01-18T17:00',
      }, 'call-move-2'),
    ]));

    await runListening({ db: seeded.db, model, modelId: MODEL_ID }, jobFor(seeded));

    expect((await activityOf(seeded.db, seeded.activityId)).startsAt.toISOString()).toBe(NEW_START);
    expect(await events(seeded.db, 'temari.appointment.updated.v1')).toHaveLength(1);
    expect(await outbound(seeded.db)).toHaveLength(1);
    expect(await events(seeded.db, 'temari.lead.handed_off.v1')).toHaveLength(1);
  });

  it('stores both tags from two tag calls in one run', async () => {
    const seeded = await seed();
    const model = modelWith(
      toolStep([toolCall('tag_conversation', { tag: 'complaint' }, 'call-tag-1')]),
      toolStep([toolCall('tag_conversation', { tag: 'legal' }, 'call-tag-2')]),
      textStep('Listo.'),
    );

    await runListening({ db: seeded.db, model, modelId: MODEL_ID }, jobFor(seeded));

    const [conversation] = await seeded.db.select().from(schema.conversations)
      .where(eq(schema.conversations.id, seeded.conversationId));
    expect(conversation?.tags).toEqual(['complaint', 'legal']);
    expect(await events(seeded.db, 'temari.lead.handed_off.v1')).toHaveLength(1);
  });

  it('stores broker and seller tags without alerting the human', async () => {
    const seeded = await seed();
    const model = modelWith(
      toolStep([toolCall('tag_conversation', { tag: 'broker' }, 'call-tag-1')]),
      toolStep([toolCall('tag_conversation', { tag: 'seller' }, 'call-tag-2')]),
      textStep('Listo.'),
    );

    await runListening({ db: seeded.db, model, modelId: MODEL_ID }, jobFor(seeded));

    const [conversation] = await seeded.db.select().from(schema.conversations)
      .where(eq(schema.conversations.id, seeded.conversationId));
    expect(conversation?.tags).toEqual(['broker', 'seller']);
    expect(await events(seeded.db, 'temari.lead.handed_off.v1')).toEqual([]);
  });

  it('stores fields from two qualify calls in one run', async () => {
    const seeded = await seed();
    const model = modelWith(
      toolStep([toolCall('qualify', { zone: 'Polanco' }, 'call-qualify-1')]),
      toolStep([toolCall('qualify', {
        budget_min: 1000000, budget_max: 2000000,
      }, 'call-qualify-2')]),
      textStep('Guardado.'),
    );

    await runListening({ db: seeded.db, model, modelId: MODEL_ID }, jobFor(seeded));

    const [lead] = await seeded.db.select().from(schema.leads)
      .where(eq(schema.leads.id, seeded.leadId));
    expect(lead?.qualification).toEqual({
      zone: 'Polanco', budget_min: 1000000, budget_max: 2000000,
    });
  });

  it('alerts once for a new complaint tag before a fatal tool failure, and a retry adds none', async () => {
    const seeded = await seed();
    const handlers = {
      ...createDefaultHandlers({ secretsKey: process.env.SECRETS_KEY ?? '' }),
      'lead.qualify': async () => { throw new Error('boom'); },
    } as Partial<Record<CommandName, Handler>>;
    const script = () => modelWith(
      toolStep([toolCall('tag_conversation', { tag: 'complaint' })]),
      toolStep([toolCall('qualify', { zone: 'Polanco' })]),
      textStep('Listo.'),
    );

    await expect(runListening({
      db: seeded.db, model: script(), modelId: MODEL_ID, handlers,
    }, jobFor(seeded))).rejects.toThrow('boom');
    const first = await events(seeded.db, 'temari.lead.handed_off.v1');
    expect(first).toHaveLength(1);
    expect((first[0]!.envelope.data as { note: string }).note.toLowerCase()).toContain('queja');

    await expect(runListening({
      db: seeded.db, model: script(), modelId: MODEL_ID, handlers,
    }, jobFor(seeded))).rejects.toThrow('boom');
    expect(await events(seeded.db, 'temari.lead.handed_off.v1')).toHaveLength(1);
  });

  it('sends one complaint alert when the model throws after tagging, and a retry adds none', async () => {
    const seeded = await seed();
    const throwing = () => {
      let step = 0;
      return new MockLanguageModelV4({
        modelId: MODEL_ID,
        doGenerate: async () => {
          step += 1;
          if (step === 1) {
            return toolStep([toolCall('tag_conversation', { tag: 'complaint' })]);
          }
          throw new Error('model down');
        },
      });
    };

    await expect(runListening({
      db: seeded.db, model: throwing(), modelId: MODEL_ID,
    }, jobFor(seeded))).rejects.toThrow('model down');
    const first = await events(seeded.db, 'temari.lead.handed_off.v1');
    expect(first).toHaveLength(1);
    expect((first[0]!.envelope.data as { note: string }).note.toLowerCase()).toContain('queja');

    await expect(runListening({
      db: seeded.db, model: throwing(), modelId: MODEL_ID,
    }, jobFor(seeded))).rejects.toThrow('model down');
    expect(await events(seeded.db, 'temari.lead.handed_off.v1')).toHaveLength(1);
  });

  it('skips before the model call on a retry after a committed move', async () => {
    const seeded = await seed();
    await runListening({
      db: seeded.db,
      model: modelWith(
        toolStep([toolCall('reschedule_appointment', {
          activity_id: seeded.activityId,
          requested_at: '2030-01-16T17:00',
        })]),
        textStep('Listo.'),
      ),
      modelId: MODEL_ID,
    }, jobFor(seeded));

    let calls = 0;
    const retryModel = new MockLanguageModelV4({
      modelId: MODEL_ID,
      doGenerate: async () => {
        calls += 1;
        return textStep('No debería llamarse.');
      },
    });
    const result = await runListening({
      db: seeded.db, model: retryModel, modelId: MODEL_ID,
    }, jobFor(seeded));

    expect(result).toEqual({ status: 'skipped', reason: 'already changed' });
    expect(calls).toBe(0);
    expect((await activityOf(seeded.db, seeded.activityId)).startsAt.toISOString()).toBe(NEW_START);
    expect(await outbound(seeded.db)).toHaveLength(1);
    expect(await events(seeded.db, 'temari.lead.handed_off.v1')).toHaveLength(1);
  });

  it('an opt-out ends the run without a reply or alert', async () => {
    const seeded = await seed();
    const model = modelWith(toolStep([toolCall('opt_out', {})]));

    expect(await runListening({
      db: seeded.db, model, modelId: MODEL_ID,
    }, jobFor(seeded))).toEqual({ status: 'opted_out' });

    const [lead] = await seeded.db.select().from(schema.leads)
      .where(eq(schema.leads.id, seeded.leadId));
    expect(lead?.assistantState).toBe('opted_out');
    expect(await outbound(seeded.db)).toEqual([]);
    expect(await events(seeded.db, 'temari.lead.handed_off.v1')).toEqual([]);
  });

  it('golden: "no puedo el jueves" only alerts the human', async () => {
    const seeded = await seed({ body: 'No puedo el jueves.' });
    const note = 'No puede el jueves; no ha propuesto otra hora.';
    const model = modelWith(toolStep([toolCall('alert_human', { note })]));

    expect(await runListening({
      db: seeded.db, model, modelId: MODEL_ID,
    }, jobFor(seeded))).toEqual({ status: 'listened' });

    const alerts = await events(seeded.db, 'temari.lead.handed_off.v1');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.envelope.data).toMatchObject({
      reason: 'listening',
      note,
      repeat: true,
    });
    expect(await outbound(seeded.db)).toEqual([]);
    expect((await activityOf(seeded.db, seeded.activityId)).status).toBe('scheduled');
    expect((await activityOf(seeded.db, seeded.activityId)).startsAt.toISOString()).toBe(OLD_START);
  });
});

describe('listening trigger', () => {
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

  it('runs the listening subscriber while in handoff and skips when not listening or no model slot', async () => {
    const seeded = await seed();
    let calls = 0;
    const model = new MockLanguageModelV4({
      modelId: MODEL_ID,
      doGenerate: async () => {
        calls += 1;
        return textStep('Nada.');
      },
    });
    const subscriber = createAssistantSubscribers({
      db: seeded.db, model, modelId: MODEL_ID,
    })['temari.message.received.v1']?.[0];
    await subscriber?.(received(seeded.leadId, seeded.conversationId, seeded.messageId));
    expect(calls).toBe(1);

    const off = await seed({ listening: false });
    const offCalls = calls;
    const offSubscriber = createAssistantSubscribers({
      db: off.db, model, modelId: MODEL_ID,
    })['temari.message.received.v1']?.[0];
    await offSubscriber?.(received(off.leadId, off.conversationId, off.messageId));
    expect(calls).toBe(offCalls);

    const noModel = await seed();
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const missing = createAssistantSubscribers({
        db: noModel.db, modelFor: async () => null,
      })['temari.message.received.v1']?.[0];
      await missing?.(received(noModel.leadId, noModel.conversationId, noModel.messageId));
    } finally {
      log.mockRestore();
    }
    expect(await outbound(noModel.db)).toEqual([]);
  });

  it('treats a busy lease as retryable', async () => {
    const seeded = await seed();
    await seeded.db.update(schema.leads).set({
      assistantRunId: newId(),
      assistantRunUntil: new Date(Date.now() + 60_000),
    }).where(eq(schema.leads.id, seeded.leadId));
    const subscriber = createAssistantSubscribers({
      db: seeded.db,
      model: modelWith(textStep('Nada.')),
      modelId: MODEL_ID,
    })['temari.message.received.v1']?.[0];

    await expect(subscriber?.(received(
      seeded.leadId, seeded.conversationId, seeded.messageId,
    ))).rejects.toMatchObject({ name: 'RetryableError' });
    expect(await outbound(seeded.db)).toEqual([]);
  });
});

describe('listening move on the visit calendar', () => {
  it('moves a visit booked on a named calendar in that calendar time', async () => {
    const seeded = await seed({ body: '¿Lo pasamos al viernes a las 10?' });
    const calendarId = newId();
    await seeded.db.insert(schema.calendars).values({
      id: calendarId, accountId: ACCOUNT, name: 'madrid', timezone: 'Europe/Madrid',
    });
    await seeded.db.insert(schema.agentAvailability).values([1, 2, 3, 4, 5].map((weekday) => ({
      id: newId(), accountId: ACCOUNT, calendarId, weekday, startMinute: 540, endMinute: 1080,
      timezone: 'Europe/Madrid',
    })));
    await seeded.db.update(schema.activities).set({ calendarId })
      .where(eq(schema.activities.id, seeded.activityId));
    // The chat is in Madrid, so 10:00 is Madrid's hour and the move keeps the visit's calendar.
    await seeded.db.update(schema.leads).set({ timezone: 'Europe/Madrid' }).where(eq(schema.leads.id, seeded.leadId));
    const model = modelWith(
      toolStep([toolCall('reschedule_appointment', {
        activity_id: seeded.activityId,
        requested_at: '2030-01-18T10:00',
      })]),
      textStep('Listo, te espero el viernes.'),
    );

    await runListening({ db: seeded.db, model, modelId: MODEL_ID }, jobFor(seeded));

    // 10:00 in Madrid is 09:00 UTC; the account default calendar would book 10:00 UTC.
    const moved = await activityOf(seeded.db, seeded.activityId);
    expect(moved.startsAt.toISOString()).toBe('2030-01-18T09:00:00.000Z');
    const sent = await outbound(seeded.db);
    expect(sent.map((message) => message.body).join('\n')).toContain('Visita reagendada:');
    expect(sent.map((message) => message.body).join('\n')).toContain('10:00');
  });

  it('reads the hour in the response timezone without a chat zone, keeps the visit on its calendar and names the zone', async () => {
    const seeded = await seed({ body: '¿Lo pasamos al viernes a las 10?' });
    const calendarId = newId();
    await seeded.db.insert(schema.calendars).values({
      id: calendarId, accountId: ACCOUNT, name: 'madrid', timezone: 'Europe/Madrid',
    });
    await seeded.db.insert(schema.agentAvailability).values([1, 2, 3, 4, 5].map((weekday) => ({
      id: newId(), accountId: ACCOUNT, calendarId, weekday, startMinute: 540, endMinute: 1080,
      timezone: 'Europe/Madrid',
    })));
    await seeded.db.update(schema.activities).set({ calendarId })
      .where(eq(schema.activities.id, seeded.activityId));
    // No chat zone: the account zone (UTC) is the response zone, so 10:00 is 10:00 UTC, which is 12:00 in Madrid.
    const model = modelWith(
      toolStep([toolCall('reschedule_appointment', {
        activity_id: seeded.activityId,
        requested_at: '2030-01-18T10:00',
      })]),
      textStep('Listo, te espero el viernes.'),
    );

    await runListening({ db: seeded.db, model, modelId: MODEL_ID }, jobFor(seeded));

    const moved = await activityOf(seeded.db, seeded.activityId);
    expect(moved.startsAt.toISOString()).toBe('2030-01-18T10:00:00.000Z');
    expect(moved.calendarId).toBe(calendarId);
    const sent = await outbound(seeded.db);
    expect(sent.map((message) => message.body).join('\n')).toContain('10:00 (GMT+0)');
  });
});

describe('listening reads a voice note (ITER-24)', () => {
  it('transcribes the newest voice note and shows its words to the listening model', async () => {
    const seeded = await seed({ body: '' });
    await seeded.db.update(schema.messages)
      .set({ attachments: [{ type: 'audio', url: 'https://files.example.com/voice.ogg' }] })
      .where(eq(schema.messages.id, seeded.messageId));
    const fetched: string[] = [];
    const fetchImpl = (async (url: string | URL | Request) => {
      fetched.push(String(url));
      return new Response(Buffer.from([1, 2, 3]), { headers: { 'content-type': 'audio/ogg' } });
    }) as typeof fetch;
    const transcription = new MockTranscriptionModelV4({
      modelId: 'gpt-transcribe',
      doGenerate: async () => ({
        text: 'Mejor el viernes a las 17',
        segments: [],
        warnings: [],
        response: { timestamp: new Date(), modelId: 'gpt-transcribe', headers: {} },
      }) as never,
    });
    let prompt = '';
    const model = new MockLanguageModelV4({
      modelId: MODEL_ID,
      doGenerate: async (options) => {
        prompt = JSON.stringify(options.prompt);
        return textStep('Listo.') as never;
      },
    });

    const result = await runListening({
      db: seeded.db,
      model,
      modelId: MODEL_ID,
      media: {
        policy: { allowedDomains: [], httpsOnly: false },
        secretsKey: 'test-key' as never,
        fetchImpl,
        modelFor: async (_account, slot) => (slot === 'transcripts' ? { model, transcription } : null),
      },
    }, jobFor(seeded));

    expect(result).toEqual({ status: 'listened' });
    expect(fetched).toEqual(['https://files.example.com/voice.ogg']);
    expect(prompt).toContain('[audio: Mejor el viernes a las 17]');
  });
});

describe('listening with a voice note that cannot be opened (ITER-24)', () => {
  it('asks for alert_human in the prompt, not the reply line', async () => {
    const seeded = await seed({ body: '' });
    await seeded.db.update(schema.messages)
      .set({ attachments: [{ type: 'audio', url: 'https://files.example.com/voice.ogg' }] })
      .where(eq(schema.messages.id, seeded.messageId));
    const fetchImpl = (async () => new Response('gone', { status: 404 })) as typeof fetch;
    const transcription = new MockTranscriptionModelV4({
      modelId: 'gpt-transcribe',
      doGenerate: async () => { throw new Error('must not be called'); },
    });
    let prompt = '';
    const model = new MockLanguageModelV4({
      modelId: MODEL_ID,
      doGenerate: async (options) => {
        prompt = JSON.stringify(options.prompt);
        return textStep('Listo.') as never;
      },
    });

    const result = await runListening({
      db: seeded.db,
      model,
      modelId: MODEL_ID,
      media: {
        policy: { allowedDomains: [], httpsOnly: false },
        secretsKey: 'test-key' as never,
        fetchImpl,
        modelFor: async (_account, slot) => (slot === 'transcripts' ? { model, transcription } : null),
      },
    }, jobFor(seeded));

    expect(result).toEqual({ status: 'listened' });
    expect(prompt).toContain('usa alert_human');
    expect(prompt).not.toContain('pídele que escriba');
  });
});

describe('a deleted message in a listening run (ITER-30)', () => {
  it('makes no model call for a message the lead deleted before the run', async () => {
    const seeded = await seed();
    await seeded.db.update(schema.messages).set({ deletedAt: new Date() })
      .where(eq(schema.messages.id, seeded.messageId));
    let calls = 0;
    const model = new MockLanguageModelV4({
      modelId: MODEL_ID,
      doGenerate: async () => {
        calls += 1;
        return textStep('Nada.');
      },
    });

    const result = await runListening({ db: seeded.db, model, modelId: MODEL_ID }, jobFor(seeded));

    expect(result).toEqual({ status: 'skipped', reason: 'deleted' });
    expect(calls).toBe(0);
    expect(await outbound(seeded.db)).toEqual([]);
  });

  it('makes no model call for an edit run on a message the lead deleted', async () => {
    const seeded = await seed();
    await seeded.db.update(schema.messages).set({
      deletedAt: new Date(),
      body: 'Nos vemos el viernes',
      versions: [{ body: 'Nos vemos el jueves', at: new Date().toISOString() }],
    }).where(eq(schema.messages.id, seeded.messageId));
    let calls = 0;
    const model = new MockLanguageModelV4({
      modelId: MODEL_ID,
      doGenerate: async () => {
        calls += 1;
        return textStep('Nada.');
      },
    });

    const result = await runListening({ db: seeded.db, model, modelId: MODEL_ID }, {
      ...jobFor(seeded, seeded.messageId),
      edit: { version: 2, oldText: 'Nos vemos el jueves' },
    });

    expect(result).toEqual({ status: 'skipped', reason: 'deleted' });
    expect(calls).toBe(0);
  });
});

