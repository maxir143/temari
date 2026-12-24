import { EventEnvelope } from '@temari/contracts';
import { executeCommand, newId, type Db } from '@temari/core';
import { createTestAccount, createTestDb, schema } from '@temari/core/testing';
import { MockLanguageModelV4 } from 'ai/test';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAssistantSubscribers } from './triggers.ts';

const FIXED_NOW = new Date('2026-12-17T16:00:00.000Z');

function testClock(start: Date = new Date()) {
  let current = start.getTime();
  return {
    now: () => new Date(current),
    sleep: async (ms: number, signal?: AbortSignal) => {
      if (signal?.aborted) return;
      current += ms;
    },
  };
}

function model() {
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

async function ingest(db: Db, ctx: Awaited<ReturnType<typeof createTestAccount>>['ctx'], phone: string) {
  return executeCommand(db, 'lead.ingest', {
    contacts: [{ kind: 'phone', value: phone }],
    source: 'api',
    first_contact: false,
  }, ctx) as Promise<{ lead_id: string; created: boolean }>;
}

function followUpDueEvent(
  accountId: string,
  leadId: string,
  afterMessageId: string,
  time: Date,
): EventEnvelope {
  return EventEnvelope.parse({
    specversion: '1.0',
    id: newId(),
    type: 'temari.assistant.due.v1',
    source: `temari/accounts/${accountId}`,
    subject: `lead/${leadId}`,
    time: time.toISOString(),
    data: {
      lead_id: leadId,
      purpose: 'follow_up',
      step: 0,
      silence_from: FIXED_NOW.toISOString(),
      after_message_id: afterMessageId,
    },
    temariactor: { type: 'system', id: 'test_runner' },
    temaricorrelation: 'cmd_test',
  });
}

function dueEvent(
  accountId: string,
  leadId: string,
  input: { activityId: string; startsAt: string },
): EventEnvelope {
  return EventEnvelope.parse({
    specversion: '1.0',
    id: newId(),
    type: 'temari.assistant.due.v1',
    source: `temari/accounts/${accountId}`,
    subject: `lead/${leadId}`,
    time: FIXED_NOW.toISOString(),
    data: {
      lead_id: leadId,
      purpose: 'visit_reminder',
      step: 0,
      activity_id: input.activityId,
      starts_at: input.startsAt,
    },
    temariactor: { type: 'system', id: 'test_runner' },
    temaricorrelation: 'cmd_test',
  });
}

describe('assistant triggers after lead.merge', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
  });

  it('runs a queued inbound event of the merged lead for the survivor, once', async () => {
    const account = await createTestAccount(db);
    const merged = await ingest(db, account.ctx, '+525512345801');
    const survivor = await ingest(db, account.ctx, '+525512345802');
    const received = await executeCommand(db, 'message.receive', {
      lead_id: merged.lead_id,
      body: 'Hola, me interesa un departamento',
      channel: 'chat',
    }, account.ctx) as { conversation_id: string; message_id: string };
    const receivedEnvelope = EventEnvelope.parse(
      (await db.select().from(schema.outbox))
        .find((row) => row.type === 'temari.message.received.v1')!.envelope,
    );
    await executeCommand(db, 'lead.merge', {
      lead_id: survivor.lead_id,
      merged_lead_id: merged.lead_id,
    }, account.ctx);

    const clock = testClock();
    const answer = createAssistantSubscribers({
      db, model: model(), modelId: 'mock-model', now: clock.now, sleep: clock.sleep,
    })['temari.message.received.v1']?.at(-1);

    await answer?.(receivedEnvelope);
    await answer?.(receivedEnvelope);

    const outbound = (await db.select().from(schema.messages))
      .filter((message) => message.direction === 'outbound');
    expect(outbound).toHaveLength(1);
    expect(outbound[0]).toMatchObject({
      conversationId: received.conversation_id,
      body: 'Hola, ¿en qué zona buscas?',
      category: 'reply',
    });
    const [session] = await db.select().from(schema.conversations)
      .where(eq(schema.conversations.id, received.conversation_id));
    expect(session?.leadId).toBe(survivor.lead_id);
    const requested = (await db.select().from(schema.outbox))
      .filter((row) => row.type === 'temari.message.delivery_requested.v1');
    expect(requested).toHaveLength(1);
    expect(requested[0]!.envelope.data).toMatchObject({
      lead_id: survivor.lead_id,
      message_id: outbound[0]!.id,
    });
  });

  it('runs a queued visit reminder of the merged lead for the survivor, once', async () => {
    const account = await createTestAccount(db);
    const merged = await ingest(db, account.ctx, '+525512345811');
    const survivor = await ingest(db, account.ctx, '+525512345812');
    const startsAt = '2026-12-18T18:00:00.000Z';
    const booked = await executeCommand(db, 'appointment.book', {
      lead_id: merged.lead_id,
      starts_at: startsAt,
      duration_minutes: 60,
      force: true,
    }, account.ctx) as { activity_id: string };
    await executeCommand(db, 'lead.merge', {
      lead_id: survivor.lead_id,
      merged_lead_id: merged.lead_id,
    }, account.ctx);

    const due = createAssistantSubscribers({
      db, now: () => FIXED_NOW,
    })['temari.assistant.due.v1']?.[0];
    const event = dueEvent(account.accountId, merged.lead_id, {
      activityId: booked.activity_id,
      startsAt,
    });

    await due?.(event);
    await due?.(event);

    const outbound = (await db.select().from(schema.messages))
      .filter((message) => message.direction === 'outbound');
    expect(outbound).toHaveLength(1);
    expect(outbound[0]).toMatchObject({
      direction: 'outbound',
      category: 'visit_reminder',
      status: 'queued',
    });
    const [session] = await db.select().from(schema.conversations)
      .where(eq(schema.conversations.id, outbound[0]!.conversationId));
    expect(session?.leadId).toBe(survivor.lead_id);
    const requested = (await db.select().from(schema.outbox))
      .filter((row) => row.type === 'temari.message.delivery_requested.v1');
    expect(requested).toHaveLength(1);
    expect(requested[0]!.envelope.data).toMatchObject({
      lead_id: survivor.lead_id,
      activity_id: booked.activity_id,
      category: 'visit_reminder',
    });
  });

  it('sends at most one follow-up when two chains merge', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(FIXED_NOW);
    try {
      const account = await createTestAccount(db);
      const merged = await ingest(db, account.ctx, '+525512345821');
      const survivor = await ingest(db, account.ctx, '+525512345822');
      const seedReply = async (leadId: string, body: string): Promise<string> => {
        await executeCommand(db, 'message.receive', {
          lead_id: leadId,
          body: 'Hola',
          channel: 'chat',
        }, account.ctx);
        const reply = await executeCommand(db, 'message.reply', {
          lead_id: leadId,
          body,
        }, {
          ...account.ctx,
          actor: { type: 'assistant', id: 'assistant' },
        }) as { message_id: string };
        return reply.message_id;
      };
      const mergedReply = await seedReply(merged.lead_id, 'Respuesta del fusionado');
      const survivorReply = await seedReply(survivor.lead_id, 'Respuesta del superviviente');
      await executeCommand(db, 'lead.merge', {
        lead_id: survivor.lead_id,
        merged_lead_id: merged.lead_id,
      }, account.ctx);

      const dueAt = new Date(FIXED_NOW.getTime() + 24 * 3600_000);
      vi.setSystemTime(dueAt);
      const due = createAssistantSubscribers({
        db, model: model(), modelId: 'mock-model', now: () => dueAt,
      })['temari.assistant.due.v1']?.[0];
      await due?.(followUpDueEvent(account.accountId, merged.lead_id, mergedReply, dueAt));
      await due?.(followUpDueEvent(account.accountId, survivor.lead_id, survivorReply, dueAt));

      const outbound = (await db.select().from(schema.messages))
        .filter((message) => message.direction === 'outbound');
      expect(outbound.filter((message) => message.category === 'follow_up')).toHaveLength(1);
      expect(outbound).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });
});
