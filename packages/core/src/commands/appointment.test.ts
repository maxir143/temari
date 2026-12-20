import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  accountA,
  accountB,
  apiKeyActor,
  assistantActor,
  context,
  freshDb,
  seedLead,
  userActor,
} from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { activities, agentAvailability, leads, memberships, outbox, users } from '../db/schema.ts';
import { withAccount, withSystem } from '../db/scope.ts';
import { newId } from '../ids.ts';
import { executeCommand } from '../pipeline.ts';
import { appointmentBookHandler } from './appointment-book.ts';

const agentMx = '018f0000-0000-7000-8000-0000000000c1';
const agentMadrid = '018f0000-0000-7000-8000-0000000000c2';
const agentOther = '018f0000-0000-7000-8000-0000000000c3';

const MX_MONDAY = '2030-01-07T10:00:00-06:00';
const MADRID_TUESDAY = '2030-01-08T10:00:00+01:00';
const MX_SLOT = [{ weekday: 1, start_minute: 600, end_minute: 660 }];

type BookResult = { activity_id: string; starts_at: string; ends_at: string };

function setAvailability(
  db: Db,
  userId: string,
  timezone = 'America/Mexico_City',
  slots = MX_SLOT,
  accountId = accountA,
) {
  return executeCommand(
    db,
    'availability.set',
    { user_id: userId, timezone, slots },
    context(accountId),
  ) as Promise<{ user_id: string; slots: number }>;
}

function book(db: Db, input: unknown, accountId = accountA) {
  return executeCommand(db, 'appointment.book', input, context(accountId)) as Promise<BookResult>;
}

function cancel(db: Db, activityId: string, accountId = accountA) {
  return executeCommand(
    db,
    'appointment.cancel',
    { activity_id: activityId },
    context(accountId),
  ) as Promise<{ activity_id: string }>;
}

function outcome(
  db: Db,
  input: unknown,
  accountId = accountA,
  actor = apiKeyActor,
) {
  return executeCommand(
    db,
    'appointment.outcome',
    input,
    context(accountId, actor),
  ) as Promise<{ activity_id: string; outcome: string }>;
}

function atNow(iso: string) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(iso));
}

describe('activities and agent availability', () => {
  let db: Db;
  let leadId: string;

  afterEach(() => {
    vi.useRealTimers();
  });

  beforeEach(async () => {
    db = await freshDb();
    await db.insert(users).values([
      { id: agentMx, email: 'Chandler7@yahoo.com' },
      { id: agentMadrid, email: 'Mitchel93@hotmail.com' },
      { id: agentOther, email: 'Cody65@yahoo.com' },
    ]);
    await db.insert(memberships).values([
      { accountId: accountA, userId: agentMx, role: 'agent' },
      { accountId: accountA, userId: agentMadrid, role: 'agent' },
      { accountId: accountB, userId: agentOther, role: 'agent' },
    ]);
    ({ leadId } = await seedLead(db));
  });

  describe('availability.set', () => {
    it('replaces all slots for the user and emits no event', async () => {
      await setAvailability(db, agentMx, 'America/Mexico_City', [
        { weekday: 1, start_minute: 600, end_minute: 660 },
        { weekday: 2, start_minute: 600, end_minute: 660 },
      ]);
      expect(await db.select().from(agentAvailability)).toHaveLength(2);

      const result = await setAvailability(db, agentMx, 'America/Mexico_City', [
        { weekday: 3, start_minute: 900, end_minute: 960 },
      ]);

      expect(result).toEqual({ user_id: agentMx, slots: 1 });
      const rows = await db.select().from(agentAvailability);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        accountId: accountA,
        userId: agentMx,
        weekday: 3,
        startMinute: 900,
        endMinute: 960,
        timezone: 'America/Mexico_City',
      });
      expect(await db.select().from(outbox)).toEqual([]);
    });

    it('rejects overlaps, bad timezones and users outside the account', async () => {
      await expect(setAvailability(db, agentMx, 'America/Mexico_City', [
        { weekday: 1, start_minute: 600, end_minute: 720 },
        { weekday: 1, start_minute: 660, end_minute: 780 },
      ])).rejects.toMatchObject({ code: 'invalid_input', message: 'overlapping slots' });
      await expect(setAvailability(db, agentMx, 'Mars/Olympus'))
        .rejects.toMatchObject({ code: 'invalid_input', message: 'invalid timezone' });
      await expect(setAvailability(db, agentOther))
        .rejects.toMatchObject({ code: 'invalid_input', message: 'user not a member' });
      expect(await db.select().from(agentAvailability)).toEqual([]);
    });
  });

  describe('appointment.book', () => {
    beforeEach(async () => {
      await setAvailability(db, agentMx);
    });

    it('books inside the slot, moves the stage and emits the event', async () => {
      const result = await book(db, {
        lead_id: leadId,
        user_id: agentMx,
        starts_at: MX_MONDAY,
        note: 'Visita',
      });

      expect(result.starts_at).toBe(new Date(MX_MONDAY).toISOString());
      expect(result.ends_at).toBe(new Date('2030-01-07T11:00:00-06:00').toISOString());
      const [activity] = await db.select().from(activities);
      expect(activity).toMatchObject({
        accountId: accountA,
        leadId,
        userId: agentMx,
        kind: 'appointment',
        status: 'scheduled',
        startsAt: new Date(MX_MONDAY),
        endsAt: new Date('2030-01-07T11:00:00-06:00'),
        note: 'Visita',
        createdBy: apiKeyActor,
      });
      const [lead] = await db.select().from(leads).where(eq(leads.id, leadId));
      expect(lead?.stage).toBe('appointment');

      const [event] = await db.select().from(outbox)
        .where(eq(outbox.type, 'temari.appointment.booked.v1'));
      expect(event).toMatchObject({
        type: 'temari.appointment.booked.v1',
        accountId: accountA,
        subject: `activity/${result.activity_id}`,
      });
      expect(event?.envelope.data).toEqual({
        activity_id: result.activity_id,
        lead_id: leadId,
        user_id: agentMx,
        starts_at: result.starts_at,
        ends_at: result.ends_at,
        ref_source: null,
        ref_id: null,
      });

      const [stageEvent] = await db.select().from(outbox)
        .where(eq(outbox.type, 'temari.lead.stage_changed.v1'));
      expect(stageEvent?.envelope.data).toEqual({
        lead_id: leadId, ref_source: null, ref_id: null, from: 'new', to: 'appointment',
      });
    });

    it('returns the existing activity when retried with the same ref', async () => {
      const input = {
        lead_id: leadId,
        user_id: agentMx,
        starts_at: MX_MONDAY,
        ref_source: 'host',
        ref_id: 'appointment-1',
        metadata: { source: 'web', ignored: null },
      };
      const first = await book(db, input);
      const [activity] = await db.select().from(activities)
        .where(eq(activities.id, first.activity_id));
      expect(activity).toMatchObject({
        refSource: 'host', refId: 'appointment-1', metadata: { source: 'web' },
      });

      const retry = await book(db, input);
      expect(retry).toEqual(first);
      expect(await db.select().from(activities)).toHaveLength(1);
      const events = await db.select().from(outbox)
        .where(eq(outbox.type, 'temari.appointment.booked.v1'));
      expect(events).toHaveLength(1);
      expect(events[0]?.envelope.data).toMatchObject({
        activity_id: first.activity_id,
        ref_source: 'host',
        ref_id: 'appointment-1',
      });
    });

    it('refuses starts outside the slot and appointments that cross its end', async () => {
      for (const starts_at of ['2030-01-07T09:59:00-06:00', '2030-01-07T12:00:00-06:00']) {
        await expect(book(db, { lead_id: leadId, user_id: agentMx, starts_at }))
          .rejects.toMatchObject({ code: 'invalid_input', message: 'outside availability' });
      }
      await expect(book(db, {
        lead_id: leadId,
        user_id: agentMx,
        starts_at: '2030-01-07T10:30:00-06:00',
      })).rejects.toMatchObject({ code: 'invalid_input', message: 'outside availability' });
      expect(await db.select().from(activities)).toEqual([]);
    });

    it('refuses an appointment that crosses midnight past the slot', async () => {
      await setAvailability(db, agentMx, 'America/Mexico_City', [
        { weekday: 1, start_minute: 1380, end_minute: 1440 },
      ]);
      await expect(book(db, {
        lead_id: leadId,
        user_id: agentMx,
        starts_at: '2030-01-07T23:30:00-06:00',
        duration_minutes: 60,
      })).rejects.toMatchObject({ code: 'invalid_input', message: 'outside availability' });
      expect(await db.select().from(activities)).toEqual([]);
    });

    it('evaluates slots in the stored timezone', async () => {
      await setAvailability(db, agentMadrid, 'Europe/Madrid', [
        { weekday: 2, start_minute: 600, end_minute: 720 },
      ]);

      await expect(book(db, { lead_id: leadId, user_id: agentMadrid, starts_at: MX_MONDAY }))
        .rejects.toMatchObject({ code: 'invalid_input', message: 'outside availability' });
      await expect(book(db, { lead_id: leadId, user_id: agentMx, starts_at: MADRID_TUESDAY }))
        .rejects.toMatchObject({ code: 'invalid_input', message: 'outside availability' });

      const madrid = await book(db, {
        lead_id: leadId,
        user_id: agentMadrid,
        starts_at: MADRID_TUESDAY,
      });
      expect(madrid.ends_at).toBe(new Date('2030-01-08T11:00:00+01:00').toISOString());
      const other = await seedLead(db, {
        leadPhone: '+525512345682',
        leadEmail: 'otra-lead@example.com',
      });
      expect(await book(db, { lead_id: other.leadId, user_id: agentMx, starts_at: MX_MONDAY }))
        .toMatchObject({ activity_id: expect.any(String) });
      expect(await db.select().from(activities)).toHaveLength(2);
    });

    it('books only one of two concurrent bookings for the same slot', async () => {
      const other = await seedLead(db, {
        leadPhone: '+525512345691',
        leadEmail: 'concurrent@example.com',
      });
      const input = { lead_id: leadId, user_id: agentMx, starts_at: MX_MONDAY };
      const outcomes = await Promise.allSettled([
        book(db, input),
        book(db, { ...input, lead_id: other.leadId }),
      ]);
      const fulfilled = outcomes.filter((outcome) => outcome.status === 'fulfilled');
      const rejected = outcomes.filter(
        (outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected',
      );

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0]?.reason).toMatchObject({
        code: 'invalid_input',
        message: 'slot taken',
      });
      expect(await db.select().from(activities)).toHaveLength(1);
    });

    it('lets only one of two concurrent bookings for the same lead with different agents win', async () => {
      await setAvailability(db, agentMadrid);

      let signalLocked!: () => void;
      const locked = new Promise<void>((resolve) => { signalLocked = resolve; });
      let allowCommit!: () => void;
      const canCommit = new Promise<void>((resolve) => { allowCommit = resolve; });

      const first = withAccount(db, accountA, async (tx) => {
        await appointmentBookHandler(tx, {
          lead_id: leadId,
          user_id: agentMx,
          starts_at: MX_MONDAY,
        }, context(accountA));
        signalLocked();
        await canCommit;
      });

      await locked;
      const second = book(db, {
        lead_id: leadId,
        user_id: agentMadrid,
        starts_at: MX_MONDAY,
      });
      // Let the second booking reach the lead row lock before the first commits.
      await new Promise((resolve) => setTimeout(resolve, 25));
      allowCommit();
      await first;

      await expect(second).rejects.toMatchObject({
        code: 'invalid_input',
        message: 'lead already has an appointment',
      });
      expect(await db.select().from(activities)).toHaveLength(1);
    });

    it('evaluates a spring-forward day in the stored timezone', async () => {
      // Europe/Madrid jumps 02:00 -> 03:00 on 2030-03-31; 02:00 does not exist.
      await setAvailability(db, agentMx, 'Europe/Madrid', [
        { weekday: 0, start_minute: 120, end_minute: 240 },
      ]);

      const booked = await book(db, {
        lead_id: leadId,
        user_id: agentMx,
        starts_at: '2030-03-31T03:30:00+02:00',
        duration_minutes: 15,
      });
      expect(booked.ends_at).toBe(new Date('2030-03-31T03:45:00+02:00').toISOString());
      const other = await seedLead(db, {
        leadPhone: '+525512345692',
        leadEmail: 'spring-forward@example.com',
      });
      await expect(book(db, {
        lead_id: other.leadId,
        user_id: agentMx,
        starts_at: '2030-03-31T01:30:00+01:00',
        duration_minutes: 15,
      })).rejects.toMatchObject({ code: 'invalid_input', message: 'outside availability' });
    });

    it('treats both occurrences of a fall-back hour as the same wall-clock slot', async () => {
      // Europe/Madrid repeats 02:00 on 2030-10-27.
      await setAvailability(db, agentMx, 'Europe/Madrid', [
        { weekday: 0, start_minute: 60, end_minute: 240 },
      ]);

      await book(db, {
        lead_id: leadId,
        user_id: agentMx,
        starts_at: '2030-10-27T02:30:00+02:00',
        duration_minutes: 90,
      });
      const other = await seedLead(db, {
        leadPhone: '+525512345693',
        leadEmail: 'fall-back@example.com',
      });
      await expect(book(db, {
        lead_id: other.leadId,
        user_id: agentMx,
        starts_at: '2030-10-27T02:30:00+01:00',
        duration_minutes: 15,
      })).rejects.toMatchObject({ code: 'invalid_input', message: 'slot taken' });
    });

    it('allows an appointment that ends exactly at midnight of the slot day', async () => {
      await setAvailability(db, agentMx, 'America/Mexico_City', [
        { weekday: 1, start_minute: 1380, end_minute: 1440 },
      ]);

      await expect(book(db, {
        lead_id: leadId,
        user_id: agentMx,
        starts_at: '2030-01-07T23:00:00-06:00',
        duration_minutes: 60,
      })).resolves.toMatchObject({ activity_id: expect.any(String) });
    });

    it('refuses a user who is a member of another account', async () => {
      await setAvailability(db, agentOther, 'America/Mexico_City', MX_SLOT, accountB);

      await expect(book(db, {
        lead_id: leadId,
        user_id: agentOther,
        starts_at: MX_MONDAY,
      })).rejects.toMatchObject({ code: 'invalid_input', message: 'user not a member' });
      await expect(setAvailability(db, agentMx, 'America/Mexico_City', MX_SLOT, accountB))
        .rejects.toMatchObject({ code: 'invalid_input', message: 'user not a member' });
      expect(await db.select().from(activities)).toEqual([]);
    });

    it('refuses booking on a trashed lead for every actor', async () => {
      await db.update(leads).set({ stage: 'trash' }).where(eq(leads.id, leadId));
      const input = { lead_id: leadId, user_id: agentMx, starts_at: MX_MONDAY };
      for (const actor of [apiKeyActor, userActor, assistantActor]) {
        await expect(executeCommand(db, 'appointment.book', input, context(accountA, actor)))
          .rejects.toMatchObject({ code: 'invalid_input', message: 'lead is trashed' });
      }
      expect(await db.select().from(activities)).toEqual([]);
    });

    it('refuses a start in the past or less than 60 minutes away', async () => {
      for (const starts_at of [
        '2020-01-06T10:00:00-06:00',
        new Date(Date.now() + 30 * 60_000).toISOString(),
      ]) {
        await expect(book(db, { lead_id: leadId, user_id: agentMx, starts_at }))
          .rejects.toMatchObject({ code: 'invalid_input', message: 'too soon' });
      }
      expect(await db.select().from(activities)).toEqual([]);
    });

    it('refuses a second future appointment until the first is cancelled', async () => {
      const first = await book(db, { lead_id: leadId, user_id: agentMx, starts_at: MX_MONDAY });
      await expect(book(db, {
        lead_id: leadId,
        user_id: agentMx,
        starts_at: '2030-01-07T10:30:00-06:00',
        duration_minutes: 15,
      })).rejects.toMatchObject({
        code: 'invalid_input',
        message: 'lead already has an appointment',
      });
      expect(await db.select().from(activities)).toHaveLength(1);

      await cancel(db, first.activity_id);
      await expect(book(db, {
        lead_id: leadId,
        user_id: agentMx,
        starts_at: '2030-01-07T10:30:00-06:00',
        duration_minutes: 15,
      })).resolves.toMatchObject({ activity_id: expect.any(String) });
    });

    it('lets only an active lead be booked by the assistant', async () => {
      const other = await seedLead(db, {
        assistantState: 'handoff',
        leadPhone: '+525512345683',
        leadEmail: 'handoff-lead@example.com',
      });
      const input = {
        lead_id: other.leadId,
        user_id: agentMx,
        starts_at: MX_MONDAY,
        duration_minutes: 15,
      };

      await expect(executeCommand(db, 'appointment.book', input, context(accountA, assistantActor)))
        .rejects.toMatchObject({ code: 'forbidden' });
      await expect(book(db, input)).resolves.toMatchObject({ activity_id: expect.any(String) });

      await db.update(leads).set({ assistantState: 'paused' }).where(eq(leads.id, leadId));
      await expect(executeCommand(db, 'appointment.book', {
        lead_id: leadId, user_id: agentMx, starts_at: MX_MONDAY,
      }, context(accountA, assistantActor))).rejects.toMatchObject({ code: 'forbidden' });
      await expect(book(db, {
        lead_id: leadId,
        user_id: agentMx,
        starts_at: '2030-01-07T10:15:00-06:00',
        duration_minutes: 15,
      })).resolves.toMatchObject({ activity_id: expect.any(String) });

      const active = await seedLead(db, {
        leadPhone: '+525512345684',
        leadEmail: 'active-lead@example.com',
      });
      await expect(executeCommand(db, 'appointment.book', {
        lead_id: active.leadId,
        user_id: agentMx,
        starts_at: '2030-01-07T10:30:00-06:00',
        duration_minutes: 15,
      }, context(accountA, assistantActor))).resolves.toMatchObject({
        activity_id: expect.any(String),
      });
    });
  });

  describe('appointment.cancel', () => {
    beforeEach(async () => {
      await setAvailability(db, agentMx);
    });

    it('refuses an overlapping appointment and frees the slot after cancellation', async () => {
      const first = await book(db, {
        lead_id: leadId,
        user_id: agentMx,
        starts_at: MX_MONDAY,
      });
      const other = await seedLead(db, {
        leadPhone: '+525512345694',
        leadEmail: 'overlap@example.com',
      });
      await expect(book(db, {
        lead_id: other.leadId,
        user_id: agentMx,
        starts_at: '2030-01-07T10:30:00-06:00',
        duration_minutes: 15,
      })).rejects.toMatchObject({ code: 'invalid_input', message: 'slot taken' });

      const cancelled = await cancel(db, first.activity_id);
      expect(cancelled).toEqual({ activity_id: first.activity_id });
      const [activity] = await db.select().from(activities).where(eq(activities.id, first.activity_id));
      expect(activity?.status).toBe('cancelled');
      const [lead] = await db.select().from(leads).where(eq(leads.id, leadId));
      expect(lead?.stage).toBe('appointment');

      const [event] = await db.select().from(outbox).where(eq(outbox.type, 'temari.appointment.cancelled.v1'));
      expect(event).toMatchObject({
        accountId: accountA,
        subject: `activity/${first.activity_id}`,
      });
      expect(event?.envelope.data).toEqual({
        activity_id: first.activity_id,
        lead_id: leadId,
        ref_source: null,
        ref_id: null,
      });

      await expect(book(db, {
        lead_id: leadId,
        user_id: agentMx,
        starts_at: '2030-01-07T10:30:00-06:00',
        duration_minutes: 15,
      })).resolves.toMatchObject({ activity_id: expect.any(String) });
    });

    it('does not cancel an appointment from another account', async () => {
      const booked = await book(db, { lead_id: leadId, user_id: agentMx, starts_at: MX_MONDAY });

      await expect(cancel(db, booked.activity_id, accountB))
        .rejects.toMatchObject({ code: 'invalid_input', message: 'appointment not found' });
      const [activity] = await db.select().from(activities).where(eq(activities.id, booked.activity_id));
      expect(activity?.status).toBe('scheduled');
    });
  });

  describe('appointment.outcome', () => {
    beforeEach(async () => {
      await setAvailability(db, agentMx);
    });

    it('marks a started visit held and emits the completed event', async () => {
      const booked = await book(db, {
        lead_id: leadId,
        user_id: agentMx,
        starts_at: MX_MONDAY,
      });
      atNow('2030-01-07T10:05:00-06:00');

      const result = await outcome(db, {
        activity_id: booked.activity_id,
        outcome: 'held',
      });

      expect(result).toEqual({ activity_id: booked.activity_id, outcome: 'held' });
      const [activity] = await db.select().from(activities)
        .where(eq(activities.id, booked.activity_id));
      expect(activity).toMatchObject({ status: 'done', outcome: 'held' });
      const [lead] = await db.select().from(leads).where(eq(leads.id, leadId));
      expect(lead?.stage).toBe('appointment');

      const [event] = await db.select().from(outbox)
        .where(eq(outbox.type, 'temari.appointment.completed.v1'));
      expect(event).toMatchObject({
        accountId: accountA,
        subject: `activity/${booked.activity_id}`,
      });
      expect(event?.envelope.data).toEqual({
        activity_id: booked.activity_id,
        lead_id: leadId,
        user_id: agentMx,
        outcome: 'held',
        ref_source: null,
        ref_id: null,
      });
    });

    it('resumes a handoff lead to active on no_show', async () => {
      const handoff = await seedLead(db, {
        assistantState: 'handoff',
        leadPhone: '+525512345695',
        leadEmail: 'handoff-outcome@example.com',
      });
      await db.update(leads)
        .set({ refSource: 'host', refId: 'lead-handoff' })
        .where(eq(leads.id, handoff.leadId));
      const booked = await book(db, {
        lead_id: handoff.leadId,
        user_id: agentMx,
        starts_at: MX_MONDAY,
      });
      atNow('2030-01-07T10:05:00-06:00');

      const result = await outcome(db, {
        activity_id: booked.activity_id,
        outcome: 'no_show',
      }, accountA, userActor);

      expect(result).toEqual({ activity_id: booked.activity_id, outcome: 'no_show' });
      const [lead] = await db.select().from(leads)
        .where(eq(leads.id, handoff.leadId));
      expect(lead).toMatchObject({ assistantState: 'active', stage: 'appointment' });
      const [completed] = await db.select().from(outbox)
        .where(eq(outbox.type, 'temari.appointment.completed.v1'));
      expect(completed?.envelope.data).toEqual({
        activity_id: booked.activity_id,
        lead_id: handoff.leadId,
        user_id: agentMx,
        outcome: 'no_show',
        ref_source: null,
        ref_id: null,
      });
      const [resumed] = await db.select().from(outbox)
        .where(eq(outbox.type, 'temari.lead.assistant_resumed.v1'));
      expect(resumed?.envelope.data).toEqual({
        lead_id: handoff.leadId,
        ref_source: 'host',
        ref_id: 'lead-handoff',
      });
    });

    it('keeps a paused lead paused on no_show', async () => {
      const paused = await seedLead(db, {
        assistantState: 'paused',
        leadPhone: '+525512345697',
        leadEmail: 'paused-outcome@example.com',
      });
      const booked = await book(db, {
        lead_id: paused.leadId,
        user_id: agentMx,
        starts_at: MX_MONDAY,
      });
      atNow('2030-01-07T10:05:00-06:00');

      await outcome(db, { activity_id: booked.activity_id, outcome: 'no_show' });

      const [lead] = await db.select().from(leads).where(eq(leads.id, paused.leadId));
      expect(lead).toMatchObject({ assistantState: 'paused', stage: 'appointment' });
      expect(await db.select().from(outbox)
        .where(eq(outbox.type, 'temari.lead.assistant_resumed.v1'))).toEqual([]);
    });

    it('rejects a visit that has not started yet', async () => {
      const booked = await book(db, {
        lead_id: leadId,
        user_id: agentMx,
        starts_at: MX_MONDAY,
      });
      atNow('2030-01-07T09:00:00-06:00');

      await expect(outcome(db, { activity_id: booked.activity_id, outcome: 'held' }))
        .rejects.toMatchObject({ code: 'invalid_input', message: 'appointment not started' });
      const [activity] = await db.select().from(activities)
        .where(eq(activities.id, booked.activity_id));
      expect(activity).toMatchObject({ status: 'scheduled', outcome: null });
    });

    it('rejects a cancelled or already-recorded visit', async () => {
      const cancelled = await book(db, {
        lead_id: leadId,
        user_id: agentMx,
        starts_at: MX_MONDAY,
      });
      await cancel(db, cancelled.activity_id);
      const other = await seedLead(db, {
        leadPhone: '+525512345696',
        leadEmail: 'done-outcome@example.com',
      });
      const booked = await book(db, {
        lead_id: other.leadId,
        user_id: agentMx,
        starts_at: MX_MONDAY,
      });
      atNow('2030-01-07T10:05:00-06:00');

      await expect(outcome(db, { activity_id: cancelled.activity_id, outcome: 'held' }))
        .rejects.toMatchObject({ code: 'invalid_input', message: 'appointment not found' });
      await outcome(db, { activity_id: booked.activity_id, outcome: 'held' });
      await expect(outcome(db, { activity_id: booked.activity_id, outcome: 'no_show' }))
        .rejects.toMatchObject({ code: 'invalid_input', message: 'appointment not found' });
    });

    it('rejects a visit from another account', async () => {
      const booked = await book(db, {
        lead_id: leadId,
        user_id: agentMx,
        starts_at: MX_MONDAY,
      });
      atNow('2030-01-07T10:05:00-06:00');

      await expect(outcome(db, {
        activity_id: booked.activity_id,
        outcome: 'held',
      }, accountB)).rejects.toMatchObject({
        code: 'invalid_input',
        message: 'appointment not found',
      });
      const [activity] = await db.select().from(activities)
        .where(eq(activities.id, booked.activity_id));
      expect(activity?.status).toBe('scheduled');
    });

    it('forbids the assistant actor', async () => {
      const booked = await book(db, {
        lead_id: leadId,
        user_id: agentMx,
        starts_at: MX_MONDAY,
      });
      atNow('2030-01-07T10:05:00-06:00');

      await expect(outcome(db, {
        activity_id: booked.activity_id,
        outcome: 'held',
      }, accountA, assistantActor)).rejects.toMatchObject({ code: 'forbidden' });
      const [activity] = await db.select().from(activities)
        .where(eq(activities.id, booked.activity_id));
      expect(activity?.status).toBe('scheduled');
    });
  });

  it('fails closed on both new tables when no account is set', async () => {
    await setAvailability(db, agentMx);
    await book(db, { lead_id: leadId, user_id: agentMx, starts_at: MX_MONDAY });

    await withSystem(db, async (tx) => {
      expect(await tx.select().from(activities)).toEqual([]);
      expect(await tx.select().from(agentAvailability)).toEqual([]);
    });
    await expect(withSystem(db, (tx) => tx.insert(activities).values({
      id: newId(),
      accountId: accountA,
      leadId,
      userId: agentMx,
      kind: 'appointment',
      status: 'scheduled',
      startsAt: new Date(MX_MONDAY),
      createdBy: apiKeyActor,
    }))).rejects.toThrow();
    await expect(withSystem(db, (tx) => tx.insert(agentAvailability).values({
      id: newId(),
      accountId: accountA,
      userId: agentMx,
      weekday: 1,
      startMinute: 600,
      endMinute: 660,
      timezone: 'America/Mexico_City',
    }))).rejects.toThrow();
    await expect(withAccount(db, accountB, (tx) => tx.insert(agentAvailability).values({
      id: newId(),
      accountId: accountA,
      userId: agentMx,
      weekday: 1,
      startMinute: 600,
      endMinute: 660,
      timezone: 'America/Mexico_City',
    }))).rejects.toThrow();
    await expect(withAccount(db, accountB, (tx) => tx.insert(activities).values({
      id: newId(),
      accountId: accountA,
      leadId,
      userId: agentMx,
      kind: 'appointment',
      status: 'scheduled',
      startsAt: new Date(MX_MONDAY),
      createdBy: apiKeyActor,
    }))).rejects.toThrow();
  });

  it('creates the activities (account, user, starts_at) index', async () => {
    const index = await db.execute(sql`
      select indexdef from pg_indexes
      where schemaname = 'public' and indexname = 'activities_account_user_starts_at_idx'
    `);
    expect(index.rows).toEqual([{
      indexdef: expect.stringContaining(
        'CREATE INDEX activities_account_user_starts_at_idx ON public.activities USING btree (account_id, user_id, starts_at)',
      ),
    }]);
  });

  it('hides activities and availability from another account', async () => {
    await setAvailability(db, agentMx);
    const booked = await book(db, { lead_id: leadId, user_id: agentMx, starts_at: MX_MONDAY });

    expect(await withAccount(db, accountB, (tx) => tx.select().from(activities))).toEqual([]);
    expect(await withAccount(db, accountB, (tx) => tx.select().from(agentAvailability))).toEqual([]);
    await expect(book(db, {
      lead_id: leadId,
      user_id: agentOther,
      starts_at: MX_MONDAY,
    }, accountB)).rejects.toMatchObject({ code: 'invalid_input', message: 'lead not found' });
    expect(await db.select().from(activities)).toHaveLength(1);
    expect((await db.select().from(activities))[0]?.id).toBe(booked.activity_id);
  });
});
