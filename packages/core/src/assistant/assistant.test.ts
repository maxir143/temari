import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  accountA,
  accountB,
  assistantActor,
  context,
  email,
  freshDb,
  phone,
  seedLead,
  systemActor,
  userActor,
} from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { withAccount } from '../db/scope.ts';
import {
  activities,
  agentAvailability,
  conversations,
  leads,
  memberships,
  messages,
  users,
} from '../db/schema.ts';
import { newId } from '../ids.ts';
import { executeCommand } from '../pipeline.ts';
import {
  countRecentAssistantReplies,
  countScheduledVisitsByUser,
  loadAssistantContext,
  loadAssistantTurn,
} from './context.ts';
import { findOpenSlots } from './slots.ts';

const mxAgent = '018f0000-0000-7000-8000-0000000000c1';
const madridAgent = '018f0000-0000-7000-8000-0000000000c2';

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
  userId: string,
  timezone: string,
  slots: { weekday: number; start_minute: number; end_minute: number }[],
  accountId = accountA,
) {
  await executeCommand(
    db,
    'availability.set',
    { user_id: userId, timezone, slots },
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
    const { leadId, connectionId } = await seedLead(db);
    const base = Date.UTC(2030, 0, 1, 12);
    const session = newId();
    await db.insert(conversations).values({
      id: session, accountId: accountA, leadId, channel: 'email', connectionId, leadAddress: email,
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
    const { leadId, connectionId } = await seedLead(db);
    const base = Date.UTC(2030, 0, 1, 12);
    const session = newId();
    await db.insert(conversations).values({
      id: session, accountId: accountA, leadId, channel: 'email', connectionId, leadAddress: email,
    });
    await db.insert(messages).values([
      {
        id: newId(), accountId: accountA, conversationId: session, direction: 'inbound',
        body: 'hola', status: 'received', sentBy: userActor, createdAt: new Date(base),
      },
      // Compact pace holds 5; 12 failed sends must not push the inbound out.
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
    const { leadId, connectionId } = await seedLead(db);
    const conversationId = newId();
    await db.insert(conversations).values({
      id: conversationId, accountId: accountA, leadId, channel: 'email',
      connectionId, leadAddress: email, lastInboundAt: new Date(),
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

  it('reads qualification, contacts and the last 20 messages oldest first', async () => {
    const db = await freshDb();
    const { leadId, connectionId } = await seedLead(db);
    const base = Date.UTC(2030, 0, 1, 12);
    await db.update(leads).set({
      name: 'Ana',
      stage: 'contacted',
      assistantState: 'paused',
      attributes: { source_note: 'keep', qualification: { zone: 'Polanco' } },
    }).where(eq(leads.id, leadId));

    // One session per lead: the whole conversation lives in a single row.
    const session = newId();
    await db.insert(conversations).values({
      id: session,
      accountId: accountA,
      leadId,
      channel: 'whatsapp',
      connectionId,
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
      channel: 'sms',
      connectionId: other.connectionId,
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

  it('never reads another account lead or its conversations', async () => {
    const db = await freshDb();
    await seedLead(db);
    const other = await seedLead(db, {
      accountId: accountB,
      leadPhone: '+525500000002',
      leadEmail: 'b@example.com',
    });
    await db.update(leads)
      .set({ name: 'Other', attributes: { qualification: { zone: 'secret' } } })
      .where(eq(leads.id, other.leadId));
    const conversationId = newId();
    const messageId = newId();
    await db.insert(conversations).values({
      id: conversationId,
      accountId: accountB,
      leadId: other.leadId,
      channel: 'sms',
      connectionId: other.connectionId,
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
    await db.insert(users).values([
      { id: mxAgent, email: 'SlotMx@example.com' },
      { id: madridAgent, email: 'SlotMadrid@example.com' },
    ]);
    await db.insert(memberships).values([
      { accountId: accountA, userId: mxAgent, role: 'agent' },
      { accountId: accountA, userId: madridAgent, role: 'agent' },
    ]);
    ({ leadId } = await seedLead(db));
  });

  it('builds slots in each agent local time', async () => {
    await setAvailability(db, mxAgent, 'America/Mexico_City', [
      { weekday: 1, start_minute: 600, end_minute: 720 },
    ]);
    await setAvailability(db, madridAgent, 'Europe/Madrid', [
      { weekday: 2, start_minute: 600, end_minute: 720 },
    ]);

    const slots = await findOpenSlots(db, accountA, {
      from: new Date('2030-01-02T00:00:00.000Z'),
      days: 7,
      durationMinutes: 60,
    });

    expect(slots.map((slot) => [
      slot.userId, slot.startsAt.toISOString(), slot.endsAt.toISOString(),
    ])).toEqual([
      [mxAgent, '2030-01-07T16:00:00.000Z', '2030-01-07T17:00:00.000Z'],
      [mxAgent, '2030-01-07T17:00:00.000Z', '2030-01-07T18:00:00.000Z'],
      [madridAgent, '2030-01-08T09:00:00.000Z', '2030-01-08T10:00:00.000Z'],
      [madridAgent, '2030-01-08T10:00:00.000Z', '2030-01-08T11:00:00.000Z'],
    ]);
    expect(await db.select().from(agentAvailability)).toHaveLength(2);
  });

  it('excludes only the booked windows of that agent', async () => {
    await setAvailability(db, mxAgent, 'America/Mexico_City', [
      { weekday: 1, start_minute: 600, end_minute: 720 },
    ]);
    await executeCommand(db, 'appointment.book', {
      lead_id: leadId,
      user_id: mxAgent,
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
      userId: mxAgent,
      startsAt: new Date('2030-01-07T17:00:00.000Z'),
      endsAt: new Date('2030-01-07T18:00:00.000Z'),
    });
  });

  it('caps at ten ordered slots', async () => {
    await setAvailability(db, mxAgent, 'UTC', [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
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
    await setAvailability(db, mxAgent, 'UTC', [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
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
    await setAvailability(db, mxAgent, 'UTC', weekly);
    await db.insert(memberships).values({
      accountId: accountB, userId: mxAgent, role: 'agent',
    });
    await setAvailability(db, mxAgent, 'UTC', weekly, accountB);
    const other = await seedLead(db, {
      accountId: accountB, leadPhone: '+525500000002', leadEmail: null,
    });
    await executeCommand(db, 'appointment.book', {
      lead_id: other.leadId,
      user_id: mxAgent,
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
    await setAvailability(db, madridAgent, 'Europe/Madrid', [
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
    await setAvailability(db, madridAgent, 'Europe/Madrid', [
      { weekday: 0, start_minute: 60, end_minute: 240 },
    ]);
    await executeCommand(db, 'appointment.book', {
      lead_id: leadId,
      user_id: madridAgent,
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
    await setAvailability(db, madridAgent, 'Europe/Madrid', [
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
    await setAvailability(db, mxAgent, 'America/Mexico_City', [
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
    await setAvailability(db, mxAgent, 'America/Mexico_City', [
      { weekday: 1, start_minute: 1380, end_minute: 1440 },
    ]);
    expect(await findOpenSlots(db, accountA, { from, days: 1, durationMinutes: 60 }))
      .toEqual([{
        userId: mxAgent,
        startsAt: new Date('2030-01-08T05:00:00.000Z'),
        endsAt: new Date('2030-01-08T06:00:00.000Z'),
      }]);

    await setAvailability(db, mxAgent, 'America/Mexico_City', [
      { weekday: 1, start_minute: 1380, end_minute: 1439 },
    ]);
    expect(await findOpenSlots(db, accountA, { from, days: 1, durationMinutes: 60 }))
      .toEqual([]);

    await setAvailability(db, mxAgent, 'UTC', [{ weekday: 0, start_minute: 0, end_minute: 1440 }]);
    expect(await findOpenSlots(db, accountA, {
      from: new Date('2020-01-05T00:00:00.000Z'),
      days: 2,
      durationMinutes: 60,
    })).toEqual([]);
  });

  it('accepts an end at local midnight only when the slot ends at 1440', async () => {
    const input = {
      lead_id: leadId,
      user_id: mxAgent,
      starts_at: '2030-01-07T23:00:00-06:00',
      duration_minutes: 60,
    };
    await setAvailability(db, mxAgent, 'America/Mexico_City', [
      { weekday: 1, start_minute: 1380, end_minute: 1439 },
    ]);
    await expect(executeCommand(db, 'appointment.book', input, context(accountA, userActor)))
      .rejects.toMatchObject({ code: 'invalid_input' });

    await setAvailability(db, mxAgent, 'America/Mexico_City', [
      { weekday: 1, start_minute: 1380, end_minute: 1440 },
    ]);
    await expect(executeCommand(db, 'appointment.book', input, context(accountA, userActor)))
      .resolves.toMatchObject({ activity_id: expect.any(String) });
  });
});

describe('countScheduledVisitsByUser', () => {
  it('counts scheduled appointments per user, scoped to account and window', async () => {
    const db = await freshDb();
    const { leadId, connectionId } = await seedLead(db);
    await db.insert(users).values([
      { id: mxAgent, email: 'mx@example.com' },
      { id: madridAgent, email: 'madrid@example.com' },
    ]);
    await db.insert(memberships).values([
      { accountId: accountA, userId: mxAgent, role: 'agent' },
      { accountId: accountB, userId: madridAgent, role: 'agent' },
    ]);
    const otherLead = (await seedLead(db, { accountId: accountB })).leadId;
    const day = new Date('2030-01-07T18:00:00.000Z');
    const dayEnd = new Date('2030-01-08T18:00:00.000Z');
    await db.insert(activities).values([
      { id: newId(), accountId: accountA, leadId, userId: mxAgent, kind: 'appointment', status: 'scheduled', startsAt: day, createdBy: systemActor },
      { id: newId(), accountId: accountA, leadId, userId: mxAgent, kind: 'appointment', status: 'scheduled', startsAt: new Date('2030-01-07T23:00:00.000Z'), createdBy: systemActor },
      { id: newId(), accountId: accountA, leadId, userId: madridAgent, kind: 'appointment', status: 'scheduled', startsAt: new Date('2030-01-07T20:00:00.000Z'), createdBy: systemActor },
      // Ignored: cancelled, other kind, other status, outside window, no user.
      { id: newId(), accountId: accountA, leadId, userId: mxAgent, kind: 'appointment', status: 'cancelled', startsAt: day, createdBy: systemActor },
      { id: newId(), accountId: accountA, leadId, userId: mxAgent, kind: 'call', status: 'scheduled', startsAt: day, createdBy: systemActor },
      { id: newId(), accountId: accountA, leadId, userId: mxAgent, kind: 'appointment', status: 'done', outcome: 'held', startsAt: day, createdBy: systemActor },
      { id: newId(), accountId: accountA, leadId, userId: mxAgent, kind: 'appointment', status: 'scheduled', startsAt: new Date('2030-01-08T18:00:00.000Z'), createdBy: systemActor },
      { id: newId(), accountId: accountA, leadId, userId: null, kind: 'appointment', status: 'scheduled', startsAt: day, createdBy: systemActor },
      // Ignored: other account.
      { id: newId(), accountId: accountB, leadId: otherLead, userId: madridAgent, kind: 'appointment', status: 'scheduled', startsAt: day, createdBy: systemActor },
    ]);

    expect(await countScheduledVisitsByUser(db, accountA, day, dayEnd)).toEqual({
      [mxAgent]: 2,
      [madridAgent]: 1,
    });
  });
});
