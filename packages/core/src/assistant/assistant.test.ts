import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  assistantActor,
  context,
  email,
  phone,
  seedLead as baseSeedLead,
  systemActor,
  userActor,
} from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { createTestAccount, createTestDb } from '../testing.ts';
import { withAccount } from '../db/scope.ts';
import {
  activities,
  agentAvailability,
  conversations,
  leadInterests,
  leads,
  messages,
  properties,
} from '../db/schema.ts';
import { newId } from '../ids.ts';
import { executeCommand } from '../pipeline.ts';
import {
  countRecentAssistantReplies,
  loadAssistantContext,
  loadAssistantTurn,
  loadEditedMessage,
  loadLeadInboundTexts,
} from './context.ts';
import { findOpenSlots } from './slots.ts';

let accountA: string;
let accountB: string;

async function freshDb(): Promise<Db> {
  const db = await createTestDb();
  accountA = (await createTestAccount(db)).accountId;
  accountB = (await createTestAccount(db)).accountId;
  return db;
}

function seedLead(db: Db, input: Parameters<typeof baseSeedLead>[1] = {}) {
  return baseSeedLead(db, { ...input, accountId: input.accountId ?? accountA });
}

type ClaimResult = { run_id: string | null };

function claim(db: Db, leadId: string, accountId = accountA, ttlSeconds?: number) {
  return executeCommand(db, 'lead.assistant_claim', {
    lead_id: leadId,
    ...(ttlSeconds === undefined ? {} : { ttl_seconds: ttlSeconds }),
  }, context(accountId, systemActor)) as Promise<ClaimResult>;
}

function release(db: Db, leadId: string, runId: string, accountId = accountA) {
  return executeCommand(db, 'lead.assistant_release', {
    lead_id: leadId,
    run_id: runId,
  }, context(accountId, systemActor)) as Promise<{ released: boolean }>;
}

async function setAvailability(
  db: Db,
  timezone: string,
  slots: { weekday: number; start_minute: number; end_minute: number }[],
  accountId = accountA,
) {
  await executeCommand(
    db,
    'availability.set',
    { timezone, slots },
    context(accountId, userActor),
  );
}

describe('assistant lease', () => {
  it('claims once, reclaims after expiry and only clears with the current run id', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    const first = await claim(db, leadId, accountA, 120);
    expect(first.run_id).toEqual(expect.any(String));

    expect(await claim(db, leadId)).toEqual({ run_id: null });
    expect(await claim(db, leadId, accountB)).toEqual({ run_id: null });

    await db.update(leads)
      .set({ assistantRunUntil: new Date(Date.now() - 1000) })
      .where(eq(leads.id, leadId));
    const second = await claim(db, leadId);
    expect(second.run_id).toEqual(expect.any(String));
    expect(second.run_id).not.toBe(first.run_id);

    expect(await release(db, leadId, first.run_id!)).toEqual({ released: false });
    expect(await release(db, leadId, second.run_id!)).toEqual({ released: true });
  });

  it('lets only one of two concurrent claims win', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    const results = await Promise.allSettled([claim(db, leadId), claim(db, leadId)]);
    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled']);
    const runIds = results.map(
      (result) => (result as PromiseFulfilledResult<ClaimResult>).value.run_id,
    );
    expect(runIds.filter(Boolean)).toHaveLength(1);
    expect(runIds.filter((runId) => runId === null)).toHaveLength(1);

    expect(await release(db, leadId, runIds.find(Boolean)!)).toEqual({ released: true });
  });
});

describe('loadAssistantContext', () => {
  it('reads the reply dedupe beyond the trimmed message window', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const base = Date.UTC(2030, 0, 1, 12);
    const session = newId();
    await db.insert(conversations).values({
      id: session, accountId: accountA, leadId, channel: 'email', leadAddress: email,
    });
    const inboundId = newId();
    await db.insert(messages).values([
      {
        id: inboundId, accountId: accountA, conversationId: session, direction: 'inbound',
        body: 'hola', status: 'received', sentBy: userActor, createdAt: new Date(base),
      },
      ...Array.from({ length: 5 }, (_, index) => ({
        id: newId(), accountId: accountA, conversationId: session, direction: 'outbound',
        body: `r${index}`, status: 'sent', sentBy: assistantActor,
        createdAt: new Date(base + (index + 1) * 1000),
      })),
    ]);

    const turn = await loadAssistantTurn(db, accountA, leadId, { messageLimit: 2 });
    expect(turn?.context.messages.map((message) => message.body)).toEqual(['r3', 'r4']);
    expect(turn?.newestInbound?.id).toBe(inboundId);
    expect(turn?.answered).toBe(false);

    await db.insert(messages).values({
      id: newId(), accountId: accountA, conversationId: session, direction: 'outbound',
      body: 'respuesta', status: 'queued', sentBy: assistantActor, createdAt: new Date(base + 6000),
      meta: { reply_to_message_id: inboundId },
    });
    expect((await loadAssistantTurn(db, accountA, leadId, { messageLimit: 2 }))?.answered)
      .toBe(true);
  });

  it('keeps the unanswered inbound when failed outbounds fill the window', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const base = Date.UTC(2030, 0, 1, 12);
    const session = newId();
    await db.insert(conversations).values({
      id: session, accountId: accountA, leadId, channel: 'email', leadAddress: email,
    });
    await db.insert(messages).values([
      {
        id: newId(), accountId: accountA, conversationId: session, direction: 'inbound',
        body: 'hola', status: 'received', sentBy: userActor, createdAt: new Date(base),
      },
      // Compact pace holds 10; 12 failed sends must not push the inbound out.
      ...Array.from({ length: 12 }, (_, index) => ({
        id: newId(), accountId: accountA, conversationId: session, direction: 'outbound',
        body: `f${index}`, status: 'failed', sentBy: assistantActor,
        createdAt: new Date(base + (index + 1) * 1000),
      })),
    ]);

    const loaded = await loadAssistantContext(db, accountA, leadId, { messageLimit: 5 });
    expect(loaded?.messages.map((message) => message.body)).toEqual(['hola']);
    expect(loaded?.storedMessageCount).toBe(13);
  });

  it('counts recent assistant replies beyond the display slice', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const conversationId = newId();
    await db.insert(conversations).values({
      id: conversationId, accountId: accountA, leadId, channel: 'email',
      leadAddress: email, lastInboundAt: new Date(),
    });
    const now = Date.now();
    await db.insert(messages).values([
      ...Array.from({ length: 9 }, (_, index) => ({
        id: newId(),
        accountId: accountA,
        conversationId,
        direction: 'outbound',
        body: `reply ${index}`,
        status: index % 2 === 0 ? 'sent' : 'queued',
        sentBy: assistantActor,
        createdAt: new Date(now - index * 1000),
      })),
      ...Array.from({ length: 20 }, (_, index) => ({
        id: newId(),
        accountId: accountA,
        conversationId,
        direction: 'inbound',
        body: `inbound ${index}`,
        status: 'received',
        sentBy: systemActor,
        createdAt: new Date(now - 10_000 - index * 1000),
      })),
    ]);

    expect(await countRecentAssistantReplies(
      db, accountA, leadId, new Date(now - 24 * 3600_000),
    )).toBe(9);
  });

  it('summarizes the lead log per category with count and newest date only', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const other = await seedLead(db, { leadPhone: '+525500000011', leadEmail: null });
    const base = Date.now() - 60_000;
    const log = (lead: string, input: Record<string, unknown>) => executeCommand(db, 'lead.log', {
      lead_id: lead,
      occurred_at: new Date(base).toISOString(),
      ...input,
    }, context(accountA, userActor));
    await log(leadId, {
      category: 'home_viewed',
      occurred_at: new Date(base).toISOString(),
      summary: 'SECRET_LOG_TEXT_PRIMERO',
    });
    await log(leadId, {
      category: 'home_viewed',
      occurred_at: new Date(base + 1000).toISOString(),
      summary: 'SECRET_LOG_TEXT_SEGUNDO',
    });
    await log(leadId, {
      category: 'search',
      occurred_at: new Date(base + 2000).toISOString(),
      summary: 'SECRET_LOG_TEXT_BUSQUEDA',
    });
    await log(other.leadId, {
      category: 'email_clicked',
      occurred_at: new Date(base + 9000).toISOString(),
      summary: 'SECRET_LOG_TEXT_OTRO_LEAD',
    });

    const loaded = await loadAssistantContext(db, accountA, leadId);
    expect(loaded!.log).toEqual([
      { category: 'search', count: 1, newestAt: new Date(base + 2000) },
      { category: 'home_viewed', count: 2, newestAt: new Date(base + 1000) },
    ]);
    expect(Object.keys(loaded!.log[0]!).sort()).toEqual(['category', 'count', 'newestAt']);
    expect(JSON.stringify(loaded)).not.toContain('SECRET_LOG_TEXT');
  });

  it('reads qualification, contacts and the last 20 messages oldest first', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const base = Date.UTC(2030, 0, 1, 12);
    await db.update(leads).set({
      name: 'Ana',
      stage: 'contacted',
      assistantState: 'paused',
      qualification: { zone: 'Polanco' },
    }).where(eq(leads.id, leadId));

    // One session per lead: the whole conversation lives in a single row.
    const session = newId();
    await db.insert(conversations).values({
      id: session,
      accountId: accountA,
      leadId,
      channel: 'chat', service: 'whatsapp',
      leadAddress: phone,
      lastInboundAt: new Date(base),
      optOutRequestedAt: new Date(base),
    });
    await db.insert(messages).values(Array.from({ length: 25 }, (_, index) => ({
      id: newId(),
      accountId: accountA,
      conversationId: session,
      direction: index % 2 === 0 ? 'outbound' : 'inbound',
      body: `m${index}`,
      status: index % 2 === 0 ? 'sent' : 'received',
      sentBy: index % 2 === 0 ? assistantActor : userActor,
      createdAt: new Date(base + index * 1000),
    })));

    const other = await seedLead(db, { leadPhone: '+525500000001', leadEmail: null });
    const otherConversation = newId();
    await db.insert(conversations).values({
      id: otherConversation,
      accountId: accountA,
      leadId: other.leadId,
      channel: 'chat', service: 'sms',
      leadAddress: '+525500000001',
    });
    await db.insert(messages).values({
      id: newId(),
      accountId: accountA,
      conversationId: otherConversation,
      direction: 'inbound',
      body: 'not mine',
      status: 'received',
      sentBy: userActor,
      createdAt: new Date(base + 200_000),
    });

    const loaded = await loadAssistantContext(db, accountA, leadId);
    expect(loaded).toMatchObject({
      lead: {
        id: leadId,
        name: 'Ana',
        stage: 'contacted',
        assistantState: 'paused',
        qualification: { zone: 'Polanco' },
      },
      contacts: [
        { kind: 'phone', value: phone },
        { kind: 'email', value: email },
      ],
    });
    expect(loaded!.conversations.map((conversation) => conversation.id)).toEqual([session]);
    expect(loaded!.conversations[0]!.optOutRequestedAt).toEqual(new Date(base));
    expect(loaded!.memory).toEqual([]);
    expect(loaded!.messages.map((message) => message.body))
      .toEqual(Array.from({ length: 20 }, (_, index) => `m${index + 5}`));
    expect(loaded!.messages[0]!.createdAt).toEqual(new Date(base + 5000));
    expect(await loadAssistantContext(db, accountB, leadId)).toBeNull();
  });

  it('orders and limits interests by the later time and never leaks a private address', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const base = Date.UTC(2030, 0, 1, 12);
    const propertyIds: string[] = [];
    for (let index = 0; index < 7; index += 1) {
      const propertyId = newId();
      propertyIds.push(propertyId);
      await db.insert(properties).values({
        id: propertyId,
        accountId: accountA,
        kind: 'house',
        name: `Casa ${index}`,
        active: index !== 6,
        state: 'Ciudad de México',
        city: 'Ciudad de México',
        neighborhood: `Colonia ${index}`,
        address: `Privada ${index}, departamento ${index}`,
        addressIsPrivate: index === 6,
      });
    }
    await db.insert(leadInterests).values(propertyIds.map((propertyId, index) => ({
      accountId: accountA,
      leadId,
      propertyId,
      interestedAt: index % 2 === 0 ? new Date(base + (index + 1) * 1000) : new Date(base + 500),
      offeredAt: index % 2 === 0 ? new Date(base + 500) : new Date(base + (index + 1) * 1000),
    })));

    const loaded = await loadAssistantContext(db, accountA, leadId);
    expect(loaded!.interests).toHaveLength(5);
    expect(loaded!.interests.map((interest) => interest.property_id))
      .toEqual(propertyIds.slice(2).reverse());
    expect(loaded!.interests[0]).toEqual({
      property_id: propertyIds[6]!,
      name: 'Casa 6',
      place: 'Colonia 6, Ciudad de México',
      active: false,
      interested: true,
      offered: true,
    });
    expect(loaded!.interests[0]!.place).not.toContain('Privada 6');
    expect(loaded!.interests[1]).toMatchObject({
      property_id: propertyIds[5]!,
      active: true,
      interested: true,
      offered: true,
    });
  });

  it('reads the newest five past visit results and propertyId on upcoming visits', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const propertyA = newId();
    const propertyB = newId();
    await db.insert(properties).values([
      { id: propertyA, accountId: accountA, kind: 'house', name: 'Casa A', active: true },
      { id: propertyB, accountId: accountA, kind: 'house', name: 'Casa B', active: true },
    ]);
    const base = Date.now();
    const day = 86_400_000;
    const past = (daysAgo: number) => new Date(base - daysAgo * day);
    const visit = (
      startsAt: Date,
      status: 'scheduled' | 'done' | 'cancelled',
      outcome: 'held' | 'no_show' | null,
      propertyId: string | null,
    ) => ({
      id: newId(),
      accountId: accountA,
      leadId,
      propertyId,
      kind: 'appointment' as const,
      status,
      outcome,
      startsAt,
      createdBy: userActor,
    });
    await db.insert(activities).values([
      visit(past(7), 'done', 'held', propertyA),
      visit(past(6), 'done', 'no_show', propertyB),
      visit(past(5), 'cancelled', null, propertyA),
      visit(past(4), 'scheduled', null, propertyB),
      visit(past(3), 'done', 'held', propertyA),
      visit(past(2), 'done', 'no_show', propertyB),
      visit(new Date(base + day), 'scheduled', null, propertyA),
    ]);

    const loaded = await loadAssistantContext(db, accountA, leadId);
    expect(loaded!.pastVisits.map((item) => ({
      startsAt: item.startsAt.toISOString(),
      propertyId: item.propertyId,
      propertyName: item.propertyName,
      result: item.result,
    }))).toEqual([
      { startsAt: past(2).toISOString(), propertyId: propertyB, propertyName: 'Casa B', result: 'no_show' },
      { startsAt: past(3).toISOString(), propertyId: propertyA, propertyName: 'Casa A', result: 'held' },
      { startsAt: past(4).toISOString(), propertyId: propertyB, propertyName: 'Casa B', result: 'unknown' },
      { startsAt: past(5).toISOString(), propertyId: propertyA, propertyName: 'Casa A', result: 'cancelled' },
      { startsAt: past(6).toISOString(), propertyId: propertyB, propertyName: 'Casa B', result: 'no_show' },
    ]);
    expect(loaded!.visits).toEqual([{
      activityId: expect.any(String),
      startsAt: new Date(base + day),
      propertyId: propertyA,
      propertyName: 'Casa A',
    }]);
  });

  it('never reads another account lead or its conversations', async () => {
    const db = await freshDb();
    await seedLead(db);
    const other = await seedLead(db, {
      accountId: accountB,
      leadPhone: '+525500000002',
      leadEmail: 'b@example.com',
    });
    await db.update(leads)
      .set({ name: 'Other', qualification: { zone: 'secret' } })
      .where(eq(leads.id, other.leadId));
    const conversationId = newId();
    const messageId = newId();
    await db.insert(conversations).values({
      id: conversationId,
      accountId: accountB,
      leadId: other.leadId,
      channel: 'chat', service: 'sms',
      leadAddress: '+525500000002',
    });
    await db.insert(messages).values({
      id: messageId,
      accountId: accountB,
      conversationId,
      direction: 'inbound',
      body: 'secret',
      status: 'received',
      sentBy: userActor,
    });

    expect(await loadAssistantContext(db, accountA, other.leadId)).toBeNull();
    const loaded = await loadAssistantContext(db, accountB, other.leadId);
    expect(loaded!.lead.id).toBe(other.leadId);
    expect(loaded!.lead.qualification).toEqual({ zone: 'secret' });
    expect(loaded!.conversations.map((conversation) => conversation.id))
      .toEqual([conversationId]);
    expect(loaded!.messages.map((message) => message.body)).toEqual(['secret']);
    expect(loaded!.messages.some((message) => message.conversationId === conversationId))
      .toBe(true);
    expect(await withAccount(db, accountA, (tx) => tx.select().from(conversations)))
      .toEqual([]);
    expect(await withAccount(db, accountA, (tx) => tx.select().from(messages)))
      .toEqual([]);
  });
});

describe('findOpenSlots', () => {
  let db: Db;
  let leadId: string;

  beforeEach(async () => {
    db = await freshDb();
    ({ leadId } = await seedLead(db));
  });

  it('builds slots in the account local time', async () => {
    await setAvailability(db, 'America/Mexico_City', [
      { weekday: 1, start_minute: 600, end_minute: 720 },
    ]);

    const slots = await findOpenSlots(db, accountA, {
      from: new Date('2030-01-02T00:00:00.000Z'),
      days: 7,
      durationMinutes: 60,
    });

    expect(slots.map((slot) => [slot.startsAt.toISOString(), slot.endsAt.toISOString()]))
      .toEqual([
        ['2030-01-07T16:00:00.000Z', '2030-01-07T17:00:00.000Z'],
        ['2030-01-07T17:00:00.000Z', '2030-01-07T18:00:00.000Z'],
      ]);
    expect(await db.select().from(agentAvailability)).toHaveLength(1);
  });

  it('excludes booked windows', async () => {
    await setAvailability(db, 'America/Mexico_City', [
      { weekday: 1, start_minute: 600, end_minute: 720 },
    ]);
    await executeCommand(db, 'appointment.book', {
      lead_id: leadId,
      starts_at: '2030-01-07T10:00:00-06:00',
      duration_minutes: 60,
    }, context(accountA, userActor));

    const slots = await findOpenSlots(db, accountA, {
      from: new Date('2030-01-02T00:00:00.000Z'),
      days: 7,
      durationMinutes: 60,
    });

    expect(slots).toHaveLength(1);
    expect(slots[0]).toMatchObject({
      startsAt: new Date('2030-01-07T17:00:00.000Z'),
      endsAt: new Date('2030-01-07T18:00:00.000Z'),
    });
  });

  it('offers a slot while overlapping appointments are under visit capacity', async () => {
    await executeCommand(db, 'account.visit_capacity_set', { visit_capacity: 2 }, {
      ...context(accountA, userActor),
      scopes: ['connections:write'],
    });
    await setAvailability(db, 'America/Mexico_City', [
      { weekday: 1, start_minute: 600, end_minute: 720 },
    ]);
    const other = await seedLead(db, {
      leadPhone: '+525500000003', leadEmail: 'capacity@example.com',
    });
    const input = {
      from: new Date('2030-01-02T00:00:00.000Z'),
      days: 7,
      durationMinutes: 60,
    };
    await executeCommand(db, 'appointment.book', {
      lead_id: leadId,
      starts_at: '2030-01-07T10:00:00-06:00',
      duration_minutes: 60,
    }, context(accountA, userActor));

    expect((await findOpenSlots(db, accountA, input)).map((slot) => slot.startsAt.toISOString()))
      .toEqual(['2030-01-07T16:00:00.000Z', '2030-01-07T17:00:00.000Z']);

    await executeCommand(db, 'appointment.book', {
      lead_id: other.leadId,
      starts_at: '2030-01-07T10:00:00-06:00',
      duration_minutes: 60,
    }, context(accountA, userActor));

    expect((await findOpenSlots(db, accountA, input)).map((slot) => slot.startsAt.toISOString()))
      .toEqual(['2030-01-07T17:00:00.000Z']);
  });

  it('caps at ten ordered slots', async () => {
    await setAvailability(db, 'UTC', [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
      weekday,
      start_minute: 0,
      end_minute: 1440,
    })));
    const from = new Date('2030-01-01T00:00:00.000Z');

    const slots = await findOpenSlots(db, accountA, {
      from,
      days: 14,
      durationMinutes: 15,
    });

    expect(slots).toHaveLength(10);
    expect(slots[0]!.startsAt).toEqual(from);
    expect(slots.map((slot) => slot.startsAt.getTime()))
      .toEqual(slots.map((slot) => slot.startsAt.getTime()).sort((a, b) => a - b));
  });

  it('honors the requested limit above the default ten', async () => {
    await setAvailability(db, 'UTC', [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
      weekday,
      start_minute: 0,
      end_minute: 1440,
    })));
    const from = new Date('2030-01-01T00:00:00.000Z');

    const slots = await findOpenSlots(db, accountA, {
      from,
      days: 14,
      durationMinutes: 15,
      limit: 25,
    });

    expect(slots).toHaveLength(25);
    expect(slots[0]!.startsAt).toEqual(from);
    expect(slots.map((slot) => slot.startsAt.getTime()))
      .toEqual(slots.map((slot) => slot.startsAt.getTime()).sort((a, b) => a - b));
  });

  it('does not read another account availability or appointment', async () => {
    const weekly = [{ weekday: 2, start_minute: 600, end_minute: 720 }];
    await setAvailability(db, 'UTC', weekly);
    await setAvailability(db, 'UTC', weekly, accountB);
    const other = await seedLead(db, {
      accountId: accountB, leadPhone: '+525500000002', leadEmail: null,
    });
    await executeCommand(db, 'appointment.book', {
      lead_id: other.leadId,
      starts_at: '2030-01-08T10:00:00.000Z',
      duration_minutes: 60,
    }, context(accountB, userActor));

    const input = { from: new Date('2030-01-08T00:00:00.000Z'), days: 1, durationMinutes: 60 };
    expect((await findOpenSlots(db, accountA, input)).map((slot) => slot.startsAt.toISOString()))
      .toEqual(['2030-01-08T10:00:00.000Z', '2030-01-08T11:00:00.000Z']);
    expect((await findOpenSlots(db, accountB, input)).map((slot) => slot.startsAt.toISOString()))
      .toEqual(['2030-01-08T11:00:00.000Z']);
    expect(await withAccount(db, accountA, (tx) => tx.select().from(activities))).toEqual([]);
    const visible = await withAccount(db, accountA, (tx) => tx.select().from(agentAvailability));
    expect(visible).toHaveLength(1);
    expect(visible[0]!.accountId).toBe(accountA);
  });

  it('skips the nonexistent local hour on a Europe/Madrid spring-forward day', async () => {
    await setAvailability(db, 'Europe/Madrid', [
      { weekday: 0, start_minute: 120, end_minute: 240 },
    ]);

    const slots = await findOpenSlots(db, accountA, {
      from: new Date('2030-03-30T22:00:00.000Z'),
      days: 1,
      durationMinutes: 60,
    });

    expect(slots.map((slot) => [slot.startsAt.toISOString(), slot.endsAt.toISOString()]))
      .toEqual([['2030-03-31T01:00:00.000Z', '2030-03-31T02:00:00.000Z']]);
  });

  it('blocks the overlapping slot on a Europe/Madrid fall-back day', async () => {
    await setAvailability(db, 'Europe/Madrid', [
      { weekday: 0, start_minute: 60, end_minute: 240 },
    ]);
    await executeCommand(db, 'appointment.book', {
      lead_id: leadId,
      starts_at: '2030-10-27T02:30:00+02:00',
      duration_minutes: 60,
    }, context(accountA, userActor));

    const slots = await findOpenSlots(db, accountA, {
      from: new Date('2030-10-26T22:00:00.000Z'),
      days: 1,
      durationMinutes: 60,
    });

    expect(slots.map((slot) => slot.startsAt.toISOString())).toEqual([
      '2030-10-27T02:00:00.000Z',
    ]);
  });

  it('reads an explicit window end on a 25-hour Europe/Madrid day', async () => {
    await setAvailability(db, 'Europe/Madrid', [
      { weekday: 0, start_minute: 1380, end_minute: 1440 },
    ]);
    // 2030-10-27 is 25 hours long: local midnight is 22:00Z the day before.
    const from = new Date('2030-10-26T22:00:00.000Z');
    // 24 hours from local midnight end at 23:00 local, losing the last hour.
    expect(await findOpenSlots(db, accountA, { from, days: 1, durationMinutes: 60 }))
      .toEqual([]);
    expect((await findOpenSlots(db, accountA, {
      from,
      until: new Date('2030-10-27T23:00:00.000Z'),
      durationMinutes: 60,
    })).map((slot) => slot.startsAt.toISOString())).toEqual(['2030-10-27T22:00:00.000Z']);
  });

  it('keeps the Mexico local grid on the Madrid DST-change days', async () => {
    await setAvailability(db, 'America/Mexico_City', [
      { weekday: 0, start_minute: 120, end_minute: 240 },
    ]);

    for (const day of ['2030-03-31', '2030-10-27']) {
      const slots = await findOpenSlots(db, accountA, {
        from: new Date(`${day}T06:00:00.000Z`),
        days: 1,
        durationMinutes: 60,
      });
      expect(slots.map((slot) => slot.startsAt.toISOString())).toEqual([
        `${day}T08:00:00.000Z`,
        `${day}T09:00:00.000Z`,
      ]);
    }
  });

  it('offers a slot ending at local midnight and skips past slots', async () => {
    const from = new Date('2030-01-07T06:00:00.000Z');
    await setAvailability(db, 'America/Mexico_City', [
      { weekday: 1, start_minute: 1380, end_minute: 1440 },
    ]);
    expect(await findOpenSlots(db, accountA, { from, days: 1, durationMinutes: 60 }))
      .toEqual([{
        startsAt: new Date('2030-01-08T05:00:00.000Z'),
        endsAt: new Date('2030-01-08T06:00:00.000Z'),
      }]);

    await setAvailability(db, 'America/Mexico_City', [
      { weekday: 1, start_minute: 1380, end_minute: 1439 },
    ]);
    expect(await findOpenSlots(db, accountA, { from, days: 1, durationMinutes: 60 }))
      .toEqual([]);

    await setAvailability(db, 'UTC', [{ weekday: 0, start_minute: 0, end_minute: 1440 }]);
    expect(await findOpenSlots(db, accountA, {
      from: new Date('2020-01-05T00:00:00.000Z'),
      days: 2,
      durationMinutes: 60,
    })).toEqual([]);
  });

  it('accepts an end at local midnight only when the slot ends at 1440', async () => {
    const input = {
      lead_id: leadId,
      starts_at: '2030-01-07T23:00:00-06:00',
      duration_minutes: 60,
    };
    await setAvailability(db, 'America/Mexico_City', [
      { weekday: 1, start_minute: 1380, end_minute: 1439 },
    ]);
    await expect(executeCommand(db, 'appointment.book', input, context(accountA, userActor)))
      .rejects.toMatchObject({ code: 'invalid_input' });

    await setAvailability(db, 'America/Mexico_City', [
      { weekday: 1, start_minute: 1380, end_minute: 1440 },
    ]);
    await expect(executeCommand(db, 'appointment.book', input, context(accountA, userActor)))
      .resolves.toMatchObject({ activity_id: expect.any(String) });
  });
});

describe('loadLeadInboundTexts', () => {
  it('counts a voice note transcript as the lead words and never a photo description', async () => {
    const db = await freshDb();
    const lead = await seedLead(db);
    const conversationId = newId();
    await db.insert(conversations).values({
      id: conversationId,
      accountId: accountA,
      leadId: lead.leadId,
      channel: 'chat', service: 'sms',
      leadAddress: '+525500000001',
    });
    await db.insert(messages).values([
      {
        id: newId(),
        accountId: accountA,
        conversationId,
        direction: 'inbound',
        body: '',
        attachments: [{ type: 'audio', url: 'https://files.example.com/voz.ogg', text: 'el lunes a las cinco' }],
        status: 'received',
        sentBy: userActor,
      },
      {
        id: newId(),
        accountId: accountA,
        conversationId,
        direction: 'inbound',
        body: 'hola',
        attachments: [{ type: 'image', url: 'https://files.example.com/casa.jpg', text: 'casa en venta' }],
        status: 'received',
        sentBy: userActor,
      },
    ]);

    const texts = await loadLeadInboundTexts(db, accountA, lead.leadId);

    expect(texts.sort()).toEqual(['el lunes a las cinco', 'hola']);
  });
});


describe('assistant context replies and reactions', () => {
  it('resolves replyTo and reactions for a target outside the message window', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const target = await executeCommand(db, 'message.reply', {
      lead_id: leadId, body: 'Te paso el precio',
    }, context(accountA, userActor)) as { message_id: string };
    await executeCommand(db, 'message.react', {
      message_id: target.message_id, emojis: ['👍'],
    }, context(accountA, userActor));
    for (const body of ['a', 'b']) {
      await executeCommand(db, 'message.receive', { lead_id: leadId, body, channel: 'chat' }, context(accountA, userActor));
    }
    await executeCommand(db, 'message.receive', {
      lead_id: leadId, body: 'Sí, el jueves', channel: 'chat', reply_to: { message_id: target.message_id },
    }, context(accountA, userActor));

    const loaded = await loadAssistantContext(db, accountA, leadId, { messageLimit: 2 });

    const reply = loaded?.messages.find((message) => message.body === 'Sí, el jueves');
    expect(reply?.replyTo).toEqual({ messageId: target.message_id, from: 'team', text: 'Te paso el precio' });
    expect(loaded?.reactions).toEqual([{
      emojis: ['👍'], at: expect.any(Date), from: 'team', text: 'Te paso el precio',
    }]);
  });

  it('gives the turn the lead edit time after an inbound is edited', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const received = await executeCommand(db, 'message.receive', {
      lead_id: leadId, body: 'Hola', channel: 'chat',
    }, context(accountA, userActor)) as { message_id: string };
    expect((await loadAssistantTurn(db, accountA, leadId))?.leadEditedAt).toBeNull();

    await executeCommand(db, 'message.edit', {
      message_id: received.message_id, body: 'Hola, ¿tienen algo en Roma?',
    }, context(accountA, userActor));

    expect((await loadAssistantTurn(db, accountA, leadId))?.leadEditedAt).toBeInstanceOf(Date);
  });
});

describe('loadEditedMessage (ITER-29b)', () => {
  it('takes as old text the version the answer saw, not the last replaced text', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const base = Date.UTC(2030, 0, 1, 12);
    const messageId = newId();
    const conversationId = newId();
    await db.insert(conversations).values({
      id: conversationId, accountId: accountA, leadId, channel: 'chat', lastInboundAt: new Date(base),
    });
    await db.insert(messages).values([
      {
        id: messageId, accountId: accountA, conversationId, direction: 'inbound', channel: 'chat',
        body: 'Martes corregido', status: 'received', sentBy: { type: 'system', id: 'lead' },
        createdAt: new Date(base),
        versions: [
          { body: 'Lunes', at: new Date(base + 2 * 60_000).toISOString() },
          { body: 'Martes', at: new Date(base + 3 * 60_000).toISOString() },
        ],
      },
      {
        id: newId(), direction: 'outbound', conversationId, accountId: accountA, channel: 'chat', body: 'Lo anoto el lunes.',
        status: 'sent', sentBy: { type: 'assistant', id: 'assistant' }, createdAt: new Date(base + 60_000),
      },
    ]);

    const edited = await loadEditedMessage(db, accountA, messageId);

    expect(edited).toMatchObject({
      version: 3,
      body: 'Martes corregido',
      previousBody: 'Lunes',
      olderBodies: ['Lunes', 'Martes'],
    });
  });

  it('takes the last replaced text when no answer came after the message', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const base = Date.UTC(2030, 0, 1, 12);
    const messageId = newId();
    const conversationId = newId();
    await db.insert(conversations).values({
      id: conversationId, accountId: accountA, leadId, channel: 'chat', lastInboundAt: new Date(base),
    });
    await db.insert(messages).values({
      id: messageId, accountId: accountA, conversationId, direction: 'inbound', channel: 'chat',
      body: 'Martes', status: 'received', sentBy: { type: 'system', id: 'lead' }, createdAt: new Date(base),
      versions: [
        { body: 'Lunes', at: new Date(base + 2 * 60_000).toISOString() },
        { body: 'Domingo', at: new Date(base + 3 * 60_000).toISOString() },
      ],
    });

    expect((await loadEditedMessage(db, accountA, messageId))?.previousBody).toBe('Domingo');
  });
});

describe('an assistant answer covers the inbounds not newer than its target (ITER-30)', () => {
  async function thread(db: Db, base: number) {
    const { leadId } = await seedLead(db);
    const session = newId();
    await db.insert(conversations).values({
      id: session, accountId: accountA, leadId, channel: 'email', leadAddress: email,
    });
    const a = newId();
    const b = newId();
    await db.insert(messages).values([
      { id: a, accountId: accountA, conversationId: session, direction: 'inbound', body: 'A',
        status: 'received', sentBy: userActor, createdAt: new Date(base + 1000) },
      { id: b, accountId: accountA, conversationId: session, direction: 'inbound', body: 'B',
        status: 'received', sentBy: userActor, createdAt: new Date(base + 2000) },
    ]);
    return { leadId, session, a, b };
  }

  it('answers A when the assistant answered B and B is then deleted', async () => {
    const db = await freshDb();
    const base = Date.UTC(2030, 0, 1, 12);
    const { leadId, session, b } = await thread(db, base);
    await db.insert(messages).values({
      id: newId(), accountId: accountA, conversationId: session, direction: 'outbound', body: 'respuesta',
      status: 'sent', sentBy: assistantActor, createdAt: new Date(base + 3000), meta: { reply_to_message_id: b },
    });
    await db.update(messages).set({ deletedAt: new Date(base + 4000) }).where(eq(messages.id, b));

    const turn = await loadAssistantTurn(db, accountA, leadId);

    expect(turn?.newestInbound).toBeTruthy();
    expect(turn?.answered).toBe(true);
  });

  it('leaves B unanswered when the assistant only answered A', async () => {
    const db = await freshDb();
    const base = Date.UTC(2030, 0, 1, 12);
    const { leadId, session, a, b } = await thread(db, base);
    await db.insert(messages).values({
      id: newId(), accountId: accountA, conversationId: session, direction: 'outbound', body: 'respuesta',
      status: 'sent', sentBy: assistantActor, createdAt: new Date(base + 3000), meta: { reply_to_message_id: a },
    });

    const turn = await loadAssistantTurn(db, accountA, leadId);

    expect(turn?.newestInbound?.id).toBe(b);
    expect(turn?.answered).toBe(false);
  });
});
