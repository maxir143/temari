import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findOpenSlots } from '../assistant/slots.ts';
import { executeQuery } from '../queries/pipeline.ts';
import {
  apiKeyActor,
  assistantActor,
  context,
  seedLead as baseSeedLead,
  userActor,
} from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { createTestAccount, createTestDb } from '../testing.ts';
import { activities, agentAvailability, leads, outbox } from '../db/schema.ts';
import { withAccount, withSystem } from '../db/scope.ts';
import { newId } from '../ids.ts';
import { executeCommand, type CommandContext } from '../pipeline.ts';
import { appointmentBookHandler } from './appointment-book.ts';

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

const MX_MONDAY = '2030-01-07T10:00:00-06:00';
const MADRID_TUESDAY = '2030-01-08T10:00:00+01:00';
const MX_SLOT = [{ weekday: 1, start_minute: 600, end_minute: 660 }];

type BookResult = { activity_id: string; starts_at: string; ends_at: string };

function setAvailability(
  db: Db,
  timezone = 'America/Mexico_City',
  slots = MX_SLOT,
  accountId = accountA,
) {
  return executeCommand(
    db,
    'availability.set',
    { timezone, slots },
    context(accountId),
  ) as Promise<{ slots: number }>;
}

function setVisitCapacity(db: Db, visit_capacity: number, accountId = accountA) {
  return executeCommand(
    db,
    'account.visit_capacity_set',
    { visit_capacity },
    { ...context(accountId), scopes: ['connections:write'] },
  ) as Promise<{ visit_capacity: number }>;
}

function book(db: Db, input: unknown, accountId = accountA) {
  return executeCommand(db, 'appointment.book', input, context(accountId)) as Promise<BookResult>;
}

function update(db: Db, input: unknown, accountId = accountA, actor = apiKeyActor) {
  return executeCommand(
    db,
    'appointment.update',
    input,
    context(accountId, actor),
  ) as Promise<{ activity_id: string; starts_at: string; ends_at: string }>;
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

function propertiesCtx(accountId = accountA): CommandContext {
  return { ...context(accountId), scopes: ['properties:write', 'leads:write', 'leads:read'] };
}

async function createProperty(
  db: Db,
  overrides: {
    accountId?: string;
    name?: string;
    active?: boolean;
    ref_source?: string;
    ref_id?: string;
  } = {},
): Promise<string> {
  const out = await executeCommand(db, 'property.upsert', {
    kind: 'house',
    subtype: 'detached',
    name: overrides.name ?? 'Casa Prueba',
    active: overrides.active ?? true,
    ...(overrides.ref_source === undefined ? {} : { ref_source: overrides.ref_source }),
    ...(overrides.ref_id === undefined ? {} : { ref_id: overrides.ref_id }),
  }, propertiesCtx(overrides.accountId ?? accountA)) as { property_id: string };
  return out.property_id;
}

let extraLeadCounter = 0;
function extraLead(db: Db, input: Parameters<typeof seedLead>[1] = {}) {
  extraLeadCounter += 1;
  return seedLead(db, {
    leadPhone: `+52550000${String(extraLeadCounter).padStart(4, '0')}`,
    leadEmail: `extra-${extraLeadCounter}@example.com`,
    ...input,
  });
}

type AppointmentListItem = {
  activity_id: string;
  lead_id: string | null;
  lead_name: string | null;
  property_id: string | null;
  property_name: string | null;
  status: string;
  outcome: string | null;
  starts_at: string;
  ends_at: string | null;
  note: string | null;
  ref_source: string | null;
  ref_id: string | null;
  metadata?: Record<string, unknown>;
  created_at: string;
  updated_at: string;
};

function listAppointments(db: Db, input: unknown, accountId = accountA) {
  return executeQuery(db, 'appointment.list', input, context(accountId)) as Promise<{
    items: AppointmentListItem[];
    next_cursor: string | null;
  }>;
}

describe('activities and agent availability', () => {
  let db: Db;
  let leadId: string;

  afterEach(() => {
    vi.useRealTimers();
  });

  beforeEach(async () => {
    db = await freshDb();
    ({ leadId } = await seedLead(db));
  });

  describe('availability.set', () => {
    it('replaces the account weekly schedule and emits no event', async () => {
      await setAvailability(db, 'America/Mexico_City', [
        { weekday: 1, start_minute: 600, end_minute: 660 },
        { weekday: 2, start_minute: 600, end_minute: 660 },
      ]);
      expect(await db.select().from(agentAvailability)).toHaveLength(2);

      const result = await setAvailability(db, 'America/Mexico_City', [
        { weekday: 3, start_minute: 900, end_minute: 960 },
      ]);

      expect(result).toEqual({ slots: 1 });
      const rows = await db.select().from(agentAvailability);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        accountId: accountA,
        weekday: 3,
        startMinute: 900,
        endMinute: 960,
        timezone: 'America/Mexico_City',
      });
      expect(await db.select().from(outbox)).toEqual([]);
    });

    it('rejects overlaps, bad timezones and invalid slots', async () => {
      await expect(setAvailability(db, 'America/Mexico_City', [
        { weekday: 1, start_minute: 600, end_minute: 720 },
        { weekday: 1, start_minute: 660, end_minute: 780 },
      ])).rejects.toMatchObject({ code: 'invalid_input', message: 'overlapping slots' });
      await expect(setAvailability(db, 'Mars/Olympus'))
        .rejects.toMatchObject({ code: 'invalid_input', message: 'invalid timezone' });
      await expect(setAvailability(db, 'America/Mexico_City', [
        { weekday: 1, start_minute: 660, end_minute: 600 },
      ])).rejects.toMatchObject({ code: 'invalid_input', message: 'invalid slot' });
      expect(await db.select().from(agentAvailability)).toEqual([]);
    });
  });

  describe('appointment.book', () => {
    beforeEach(async () => {
      await setAvailability(db);
    });

    it('books inside the slot, moves the stage and emits the event', async () => {
      const result = await book(db, {
        lead_id: leadId,
        starts_at: MX_MONDAY,
        note: 'Visita',
      });

      expect(result.starts_at).toBe(new Date(MX_MONDAY).toISOString());
      expect(result.ends_at).toBe(new Date('2030-01-07T11:00:00-06:00').toISOString());
      const [activity] = await db.select().from(activities);
      expect(activity).toMatchObject({
        accountId: accountA,
        leadId,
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
        property_id: null,
        starts_at: result.starts_at,
        ends_at: result.ends_at,
        ref_source: null,
        ref_id: null,
        mode: 'in_person',
        meeting_url: null,
        calendar: null,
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
        await expect(book(db, { lead_id: leadId, starts_at }))
          .rejects.toMatchObject({ code: 'invalid_input', message: 'outside availability' });
      }
      await expect(book(db, {
        lead_id: leadId,
        starts_at: '2030-01-07T10:30:00-06:00',
      })).rejects.toMatchObject({ code: 'invalid_input', message: 'outside availability' });
      expect(await db.select().from(activities)).toEqual([]);
    });

    it('refuses an appointment that crosses midnight past the slot', async () => {
      await setAvailability(db, 'America/Mexico_City', [
        { weekday: 1, start_minute: 1380, end_minute: 1440 },
      ]);
      await expect(book(db, {
        lead_id: leadId,
        starts_at: '2030-01-07T23:30:00-06:00',
        duration_minutes: 60,
      })).rejects.toMatchObject({ code: 'invalid_input', message: 'outside availability' });
      expect(await db.select().from(activities)).toEqual([]);
    });

    it('evaluates slots in the stored timezone', async () => {
      await setAvailability(db, 'Europe/Madrid', [
        { weekday: 2, start_minute: 600, end_minute: 720 },
      ]);

      await expect(book(db, { lead_id: leadId, starts_at: MX_MONDAY }))
        .rejects.toMatchObject({ code: 'invalid_input', message: 'outside availability' });

      const madrid = await book(db, {
        lead_id: leadId,
        starts_at: MADRID_TUESDAY,
      });
      expect(madrid.ends_at).toBe(new Date('2030-01-08T11:00:00+01:00').toISOString());
      expect(await db.select().from(activities)).toHaveLength(1);
    });

    it('books only one of two concurrent bookings for the same slot', async () => {
      const other = await seedLead(db, {
        leadPhone: '+525512345691',
        leadEmail: 'concurrent@example.com',
      });
      const input = { lead_id: leadId, starts_at: MX_MONDAY };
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

    it('lets only one of two concurrent bookings for the same lead win', async () => {
      let signalLocked!: () => void;
      const locked = new Promise<void>((resolve) => { signalLocked = resolve; });
      let allowCommit!: () => void;
      const canCommit = new Promise<void>((resolve) => { allowCommit = resolve; });

      const first = withAccount(db, accountA, async (tx) => {
        await appointmentBookHandler(tx, {
          lead_id: leadId,
          starts_at: MX_MONDAY,
        }, context(accountA));
        signalLocked();
        await canCommit;
      });

      await locked;
      const second = book(db, {
        lead_id: leadId,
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
      await setAvailability(db, 'Europe/Madrid', [
        { weekday: 0, start_minute: 120, end_minute: 240 },
      ]);

      const booked = await book(db, {
        lead_id: leadId,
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
        starts_at: '2030-03-31T01:30:00+01:00',
        duration_minutes: 15,
      })).rejects.toMatchObject({ code: 'invalid_input', message: 'outside availability' });
    });

    it('treats both occurrences of a fall-back hour as the same wall-clock slot', async () => {
      // Europe/Madrid repeats 02:00 on 2030-10-27.
      await setAvailability(db, 'Europe/Madrid', [
        { weekday: 0, start_minute: 60, end_minute: 240 },
      ]);

      await book(db, {
        lead_id: leadId,
        starts_at: '2030-10-27T02:30:00+02:00',
        duration_minutes: 90,
      });
      const other = await seedLead(db, {
        leadPhone: '+525512345693',
        leadEmail: 'fall-back@example.com',
      });
      await expect(book(db, {
        lead_id: other.leadId,
        starts_at: '2030-10-27T02:30:00+01:00',
        duration_minutes: 15,
      })).rejects.toMatchObject({ code: 'invalid_input', message: 'slot taken' });
    });

    it('allows an appointment that ends exactly at midnight of the slot day', async () => {
      await setAvailability(db, 'America/Mexico_City', [
        { weekday: 1, start_minute: 1380, end_minute: 1440 },
      ]);

      await expect(book(db, {
        lead_id: leadId,
        starts_at: '2030-01-07T23:00:00-06:00',
        duration_minutes: 60,
      })).resolves.toMatchObject({ activity_id: expect.any(String) });
    });

    it('rejects an overlapping second booking at visit capacity 1', async () => {
      const first = await book(db, { lead_id: leadId, starts_at: MX_MONDAY });
      const other = await seedLead(db, {
        leadPhone: '+525512345681',
        leadEmail: 'capacity-one@example.com',
      });

      await expect(book(db, {
        lead_id: other.leadId,
        starts_at: '2030-01-07T10:30:00-06:00',
        duration_minutes: 15,
      })).rejects.toMatchObject({ code: 'invalid_input', message: 'slot taken' });
      expect(await db.select().from(activities)).toHaveLength(1);
      expect(first.activity_id).toEqual(expect.any(String));
    });

    it('accepts the second overlapping booking at capacity 2 and rejects the third', async () => {
      expect(await setVisitCapacity(db, 2)).toEqual({ visit_capacity: 2 });
      const second = await seedLead(db, {
        leadPhone: '+525512345685',
        leadEmail: 'capacity-two-a@example.com',
      });
      const third = await seedLead(db, {
        leadPhone: '+525512345686',
        leadEmail: 'capacity-two-b@example.com',
      });

      await book(db, { lead_id: leadId, starts_at: MX_MONDAY });
      await expect(book(db, {
        lead_id: second.leadId,
        starts_at: '2030-01-07T10:30:00-06:00',
        duration_minutes: 15,
      })).resolves.toMatchObject({ activity_id: expect.any(String) });
      await expect(book(db, {
        lead_id: third.leadId,
        starts_at: '2030-01-07T10:40:00-06:00',
        duration_minutes: 15,
      })).rejects.toMatchObject({ code: 'invalid_input', message: 'slot taken' });
      expect(await db.select().from(activities)).toHaveLength(2);
    });

    it('refuses booking on a trashed lead for every actor', async () => {
      await db.update(leads).set({ stage: 'trash' }).where(eq(leads.id, leadId));
      const input = { lead_id: leadId, starts_at: MX_MONDAY };
      for (const actor of [apiKeyActor, userActor, assistantActor]) {
        await expect(executeCommand(db, 'appointment.book', input, context(accountA, actor)))
          .rejects.toMatchObject({ code: 'invalid_input', message: 'lead is trashed' });
      }
      expect(await db.select().from(activities)).toEqual([]);
    });

    it('refuses booking on a discarded lead for every actor', async () => {
      await db.update(leads).set({ stage: 'discarded' }).where(eq(leads.id, leadId));
      const input = { lead_id: leadId, starts_at: MX_MONDAY };
      for (const actor of [apiKeyActor, userActor, assistantActor]) {
        await expect(executeCommand(db, 'appointment.book', input, context(accountA, actor)))
          .rejects.toMatchObject({ code: 'invalid_input', message: 'lead is discarded' });
      }
      expect(await db.select().from(activities)).toEqual([]);
    });

    it('refuses a start in the past or less than 60 minutes away', async () => {
      for (const starts_at of [
        '2020-01-06T10:00:00-06:00',
        new Date(Date.now() + 30 * 60_000).toISOString(),
      ]) {
        await expect(book(db, { lead_id: leadId, starts_at }))
          .rejects.toMatchObject({ code: 'invalid_input', message: 'too soon' });
      }
      expect(await db.select().from(activities)).toEqual([]);
    });

    it('refuses a second future appointment until the first is cancelled', async () => {
      const first = await book(db, { lead_id: leadId, starts_at: MX_MONDAY });
      await expect(book(db, {
        lead_id: leadId,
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
        starts_at: MX_MONDAY,
        duration_minutes: 15,
      };

      await expect(executeCommand(db, 'appointment.book', input, context(accountA, assistantActor)))
        .rejects.toMatchObject({ code: 'forbidden' });
      await expect(book(db, input)).resolves.toMatchObject({ activity_id: expect.any(String) });

      await db.update(leads).set({ assistantState: 'paused' }).where(eq(leads.id, leadId));
      await expect(executeCommand(db, 'appointment.book', {
        lead_id: leadId, starts_at: MX_MONDAY,
      }, context(accountA, assistantActor))).rejects.toMatchObject({ code: 'forbidden' });
      await expect(book(db, {
        lead_id: leadId,
        starts_at: '2030-01-07T10:15:00-06:00',
        duration_minutes: 15,
      })).resolves.toMatchObject({ activity_id: expect.any(String) });

      const active = await seedLead(db, {
        leadPhone: '+525512345684',
        leadEmail: 'active-lead@example.com',
      });
      await expect(executeCommand(db, 'appointment.book', {
        lead_id: active.leadId,
        starts_at: '2030-01-07T10:30:00-06:00',
        duration_minutes: 15,
      }, context(accountA, assistantActor))).resolves.toMatchObject({
        activity_id: expect.any(String),
      });
    });

    it('defaults the property to the lead anchor, honors explicit null and refs, and refuses another account', async () => {
      await setVisitCapacity(db, 5);
      const anchor = await createProperty(db, { name: 'Casa Ancla' });
      await db.update(leads).set({ anchorPropertyId: anchor }).where(eq(leads.id, leadId));

      const anchored = await book(db, { lead_id: leadId, starts_at: MX_MONDAY });
      const [anchoredRow] = await db.select().from(activities)
        .where(eq(activities.id, anchored.activity_id));
      expect(anchoredRow?.propertyId).toBe(anchor);
      const [anchoredEvent] = await db.select().from(outbox)
        .where(eq(outbox.type, 'temari.appointment.booked.v1'));
      expect(anchoredEvent?.envelope.data).toMatchObject({
        lead_id: leadId,
        property_id: anchor,
      });

      const nullLead = await extraLead(db);
      await db.update(leads).set({ anchorPropertyId: anchor }).where(eq(leads.id, nullLead.leadId));
      const explicitNull = await book(db, {
        lead_id: nullLead.leadId,
        starts_at: '2030-01-07T10:15:00-06:00',
        duration_minutes: 15,
        property_id: null,
      });
      const [nullRow] = await db.select().from(activities)
        .where(eq(activities.id, explicitNull.activity_id));
      expect(nullRow?.propertyId).toBeNull();

      const refProperty = await createProperty(db, {
        name: 'Casa Ref',
        ref_source: 'host-properties',
        ref_id: 'prop-ref-1',
      });
      const refLead = await extraLead(db);
      await db.update(leads).set({ anchorPropertyId: anchor }).where(eq(leads.id, refLead.leadId));
      const referenced = await book(db, {
        lead_id: refLead.leadId,
        starts_at: '2030-01-07T10:30:00-06:00',
        duration_minutes: 15,
        property_ref_source: 'host-properties',
        property_ref_id: 'prop-ref-1',
      });
      const [refRow] = await db.select().from(activities)
        .where(eq(activities.id, referenced.activity_id));
      expect(refRow?.propertyId).toBe(refProperty);

      const inactive = await createProperty(db, { name: 'Casa Inactiva', active: false });
      const inactiveLead = await extraLead(db);
      const inactiveBooked = await book(db, {
        lead_id: inactiveLead.leadId,
        starts_at: '2030-01-07T10:45:00-06:00',
        duration_minutes: 15,
        property_id: inactive,
      });
      const [inactiveRow] = await db.select().from(activities)
        .where(eq(activities.id, inactiveBooked.activity_id));
      expect(inactiveRow?.propertyId).toBe(inactive);

      const foreign = await createProperty(db, {
        accountId: accountB,
        name: 'Casa Ajena',
        ref_source: 'host-b',
        ref_id: 'foreign-1',
      });
      const foreignLead = await extraLead(db);
      await expect(book(db, {
        lead_id: foreignLead.leadId,
        starts_at: '2030-01-07T10:00:00-06:00',
        property_id: foreign,
        force: true,
      })).rejects.toMatchObject({ code: 'invalid_input', message: 'property not found' });
      await expect(book(db, {
        lead_id: foreignLead.leadId,
        starts_at: '2030-01-07T10:00:00-06:00',
        property_ref_source: 'host-b',
        property_ref_id: 'foreign-1',
        force: true,
      })).rejects.toMatchObject({ code: 'invalid_input', message: 'property not found' });
      await expect(book(db, {
        lead_id: foreignLead.leadId,
        starts_at: '2030-01-07T10:00:00-06:00',
        property_id: '018f0000-0000-7000-8000-0000000000ff',
        force: true,
      })).rejects.toMatchObject({ code: 'invalid_input', message: 'property not found' });
      expect(await db.select().from(activities)).toHaveLength(4);
    });

    it('force skips notice, past time, availability, capacity and one-visit checks', async () => {
      const past = await book(db, {
        lead_id: leadId,
        starts_at: '2020-01-06T10:00:00-06:00',
        force: true,
      });
      const [pastRow] = await db.select().from(activities).where(eq(activities.id, past.activity_id));
      expect(pastRow?.status).toBe('scheduled');

      const outsideLead = await extraLead(db);
      const outside = await book(db, {
        lead_id: outsideLead.leadId,
        starts_at: '2030-01-07T12:00:00-06:00',
        force: true,
      });
      const [outsideRow] = await db.select().from(activities)
        .where(eq(activities.id, outside.activity_id));
      expect(outsideRow?.status).toBe('scheduled');

      const visitLead = await extraLead(db);
      await book(db, { lead_id: visitLead.leadId, starts_at: MX_MONDAY });
      const forced = await book(db, {
        lead_id: visitLead.leadId,
        starts_at: '2030-01-07T10:30:00-06:00',
        duration_minutes: 15,
        force: true,
      });
      expect(forced.activity_id).toEqual(expect.any(String));
      expect((await db.select().from(activities)).filter((row) => row.leadId === visitLead.leadId))
        .toHaveLength(2);

      atNow('2030-01-07T09:30:00-06:00');
      const soonLead = await extraLead(db);
      const soon = await book(db, {
        lead_id: soonLead.leadId,
        starts_at: MX_MONDAY,
        force: true,
      });
      expect(soon.activity_id).toEqual(expect.any(String));
    });

    it('forbids force for the assistant actor and books only with force without a lead', async () => {
      await expect(executeCommand(db, 'appointment.book', {
        lead_id: leadId,
        starts_at: '2030-01-07T12:00:00-06:00',
        force: true,
      }, context(accountA, assistantActor))).rejects.toMatchObject({ code: 'forbidden' });
      expect(await db.select().from(activities)).toEqual([]);

      await expect(book(db, { starts_at: MX_MONDAY })).rejects.toMatchObject({
        code: 'invalid_input',
        message: 'lead required',
      });
      expect(await db.select().from(activities)).toEqual([]);

      const busy = await book(db, { starts_at: MX_MONDAY, force: true });
      const [busyRow] = await db.select().from(activities)
        .where(eq(activities.id, busy.activity_id));
      expect(busyRow).toMatchObject({
        leadId: null,
        propertyId: null,
        kind: 'appointment',
        status: 'scheduled',
      });
      const [event] = await db.select().from(outbox)
        .where(eq(outbox.type, 'temari.appointment.booked.v1'));
      expect(event?.envelope.data).toMatchObject({ lead_id: null, property_id: null });
      expect(await db.select().from(outbox)
        .where(eq(outbox.type, 'temari.lead.stage_changed.v1'))).toEqual([]);
    });

    it('returns the same busy time on retry with the same ref', async () => {
      const input = {
        starts_at: MX_MONDAY,
        force: true,
        ref_source: 'host-busy',
        ref_id: 'busy-1',
      };
      const first = await book(db, input);
      const second = await book(db, input);
      expect(second).toEqual(first);
      expect(await db.select().from(activities)).toHaveLength(1);
    });

    it('blocks normal bookings and open slots with busy time until it is cancelled', async () => {
      const openBefore = await findOpenSlots(db, accountA, {
        from: new Date('2030-01-02T00:00:00.000Z'),
        days: 7,
        durationMinutes: 60,
      });
      expect(openBefore.map((slot) => slot.startsAt.toISOString()))
        .toEqual(['2030-01-07T16:00:00.000Z']);

      const busy = await book(db, { starts_at: MX_MONDAY, force: true });
      expect(await findOpenSlots(db, accountA, {
        from: new Date('2030-01-02T00:00:00.000Z'),
        days: 7,
        durationMinutes: 60,
      })).toEqual([]);
      await expect(book(db, {
        lead_id: leadId,
        starts_at: '2030-01-07T10:30:00-06:00',
        duration_minutes: 30,
      })).rejects.toMatchObject({ code: 'invalid_input', message: 'slot taken' });

      await cancel(db, busy.activity_id);
      expect((await findOpenSlots(db, accountA, {
        from: new Date('2030-01-02T00:00:00.000Z'),
        days: 7,
        durationMinutes: 60,
      })).map((slot) => slot.startsAt.toISOString()))
        .toEqual(['2030-01-07T16:00:00.000Z']);
      await expect(book(db, { lead_id: leadId, starts_at: MX_MONDAY }))
        .resolves.toMatchObject({ activity_id: expect.any(String) });
    });

    it('counts busy time as one place under visit capacity', async () => {
      expect(await setVisitCapacity(db, 3)).toEqual({ visit_capacity: 3 });
      await book(db, { starts_at: MX_MONDAY, force: true });
      const first = await extraLead(db);
      const second = await extraLead(db);
      const third = await extraLead(db);
      for (const lead of [first, second]) {
        await expect(book(db, {
          lead_id: lead.leadId,
          starts_at: MX_MONDAY,
          duration_minutes: 30,
        })).resolves.toMatchObject({ activity_id: expect.any(String) });
      }
      await expect(book(db, {
        lead_id: third.leadId,
        starts_at: MX_MONDAY,
        duration_minutes: 30,
      })).rejects.toMatchObject({ code: 'invalid_input', message: 'slot taken' });
    });
  });

  describe('appointment.update', () => {
    beforeEach(async () => {
      await setAvailability(db);
    });

    it('moves a visit to a free time, keeps its length when duration is omitted and emits updated', async () => {
      await setAvailability(db, 'America/Mexico_City', [
        { weekday: 1, start_minute: 600, end_minute: 720 },
      ]);
      const booked = await book(db, {
        lead_id: leadId,
        starts_at: MX_MONDAY,
        duration_minutes: 30,
      });

      const moved = await update(db, {
        activity_id: booked.activity_id,
        starts_at: '2030-01-07T11:00:00-06:00',
      });

      expect(moved).toEqual({
        activity_id: booked.activity_id,
        starts_at: new Date('2030-01-07T11:00:00-06:00').toISOString(),
        ends_at: new Date('2030-01-07T11:30:00-06:00').toISOString(),
      });
      const [activity] = await db.select().from(activities)
        .where(eq(activities.id, booked.activity_id));
      expect(activity).toMatchObject({
        status: 'scheduled',
        startsAt: new Date('2030-01-07T11:00:00-06:00'),
        endsAt: new Date('2030-01-07T11:30:00-06:00'),
      });
      const updated = await db.select().from(outbox)
        .where(eq(outbox.type, 'temari.appointment.updated.v1'));
      expect(updated).toHaveLength(1);
      expect(updated[0]).toMatchObject({
        accountId: accountA,
        subject: `activity/${booked.activity_id}`,
      });
      expect(updated[0]?.envelope.data).toEqual({
        activity_id: booked.activity_id,
        lead_id: leadId,
        property_id: null,
        starts_at: moved.starts_at,
        ends_at: moved.ends_at,
        previous_starts_at: new Date(MX_MONDAY).toISOString(),
        ref_source: null,
        ref_id: null,
        mode: 'in_person',
        meeting_url: null,
        calendar: null,
      });
    });

    it('moves into a time overlapping its own old slot', async () => {
      await setAvailability(db, 'America/Mexico_City', [
        { weekday: 1, start_minute: 600, end_minute: 720 },
      ]);
      const booked = await book(db, { lead_id: leadId, starts_at: MX_MONDAY });

      await expect(update(db, {
        activity_id: booked.activity_id,
        starts_at: '2030-01-07T10:30:00-06:00',
      })).resolves.toMatchObject({ activity_id: booked.activity_id });
      const [activity] = await db.select().from(activities)
        .where(eq(activities.id, booked.activity_id));
      expect(activity?.startsAt).toEqual(new Date('2030-01-07T10:30:00-06:00'));
    });

    it('refuses a full slot and an outside-availability time unless forced', async () => {
      await setAvailability(db, 'America/Mexico_City', [
        { weekday: 1, start_minute: 600, end_minute: 780 },
      ]);
      const first = await book(db, { lead_id: leadId, starts_at: MX_MONDAY });
      const other = await extraLead(db);
      await book(db, {
        lead_id: other.leadId,
        starts_at: '2030-01-07T11:00:00-06:00',
      });

      await expect(update(db, {
        activity_id: first.activity_id,
        starts_at: '2030-01-07T11:00:00-06:00',
      })).rejects.toMatchObject({ code: 'invalid_input', message: 'slot taken' });
      await expect(update(db, {
        activity_id: first.activity_id,
        starts_at: '2030-01-07T13:00:00-06:00',
      })).rejects.toMatchObject({ code: 'invalid_input', message: 'outside availability' });

      const forced = await update(db, {
        activity_id: first.activity_id,
        starts_at: '2030-01-07T11:00:00-06:00',
        force: true,
      });
      expect(forced.starts_at).toBe(new Date('2030-01-07T11:00:00-06:00').toISOString());
      await expect(update(db, {
        activity_id: first.activity_id,
        starts_at: '2030-01-07T14:00:00-06:00',
        force: true,
      })).resolves.toMatchObject({ activity_id: first.activity_id });
    });

    it('runs no calendar checks for a note-only change and emits previous_starts_at equal to starts_at', async () => {
      const booked = await book(db, { lead_id: leadId, starts_at: MX_MONDAY });
      await setAvailability(db, 'America/Mexico_City', []);

      const updated = await update(db, {
        activity_id: booked.activity_id,
        note: 'Trae llaves',
      });

      expect(updated.starts_at).toBe(booked.starts_at);
      const [activity] = await db.select().from(activities)
        .where(eq(activities.id, booked.activity_id));
      expect(activity?.note).toBe('Trae llaves');
      const [event] = await db.select().from(outbox)
        .where(eq(outbox.type, 'temari.appointment.updated.v1'));
      expect(event?.envelope.data).toMatchObject({
        starts_at: booked.starts_at,
        previous_starts_at: booked.starts_at,
      });
    });

    it('runs no calendar checks for note, metadata or property changes on a row with no ends_at', async () => {
      const propertyId = await createProperty(db, { name: 'Casa Nula' });
      const booked = await book(db, { lead_id: leadId, starts_at: MX_MONDAY });
      await setAvailability(db, 'America/Mexico_City', []);
      for (const change of [
        { note: 'Trae llaves' },
        { metadata: { source: 'panel' } },
        { property_id: propertyId },
      ]) {
        await db.update(activities).set({ endsAt: null })
          .where(eq(activities.id, booked.activity_id));
        await expect(update(db, { activity_id: booked.activity_id, ...change }))
          .resolves.toMatchObject({ activity_id: booked.activity_id, starts_at: booked.starts_at });
      }
      const [activity] = await db.select().from(activities)
        .where(eq(activities.id, booked.activity_id));
      expect(activity).toMatchObject({
        note: 'Trae llaves',
        metadata: { source: 'panel' },
        propertyId,
      });
    });

    it('emits no event when the update changes nothing', async () => {
      const booked = await book(db, {
        lead_id: leadId,
        starts_at: MX_MONDAY,
        note: 'Visita',
      });
      const before = await db.select().from(activities)
        .where(eq(activities.id, booked.activity_id));

      const result = await update(db, {
        activity_id: booked.activity_id,
        starts_at: MX_MONDAY,
        note: 'Visita',
      });

      expect(result).toEqual(booked);
      const after = await db.select().from(activities)
        .where(eq(activities.id, booked.activity_id));
      expect(after[0]?.updatedAt).toEqual(before[0]?.updatedAt);
      expect(await db.select().from(outbox)
        .where(eq(outbox.type, 'temari.appointment.updated.v1'))).toEqual([]);
    });

    it('refuses a cancelled visit and updates by host ref keeping the same row', async () => {
      const booked = await book(db, {
        lead_id: leadId,
        starts_at: MX_MONDAY,
        ref_source: 'host-cal',
        ref_id: 'visit-update-1',
      });
      const byRef = await update(db, {
        ref_source: 'host-cal',
        ref_id: 'visit-update-1',
        starts_at: '2030-01-07T10:15:00-06:00',
        duration_minutes: 30,
      });
      expect(byRef.activity_id).toBe(booked.activity_id);
      const [row] = await db.select().from(activities)
        .where(eq(activities.id, booked.activity_id));
      expect(row).toMatchObject({
        refSource: 'host-cal',
        refId: 'visit-update-1',
        startsAt: new Date('2030-01-07T10:15:00-06:00'),
        endsAt: new Date('2030-01-07T10:45:00-06:00'),
      });
      const [event] = await db.select().from(outbox)
        .where(eq(outbox.type, 'temari.appointment.updated.v1'));
      expect(event?.envelope.data).toMatchObject({
        activity_id: booked.activity_id,
        ref_source: 'host-cal',
        ref_id: 'visit-update-1',
      });

      await cancel(db, booked.activity_id);
      await expect(update(db, {
        activity_id: booked.activity_id,
        note: 'no debe cambiar',
      })).rejects.toMatchObject({ code: 'invalid_input', message: 'appointment not found' });
    });

    it('lets only one of two concurrent moves into one free place win', async () => {
      await setAvailability(db, 'America/Mexico_City', [
        { weekday: 1, start_minute: 600, end_minute: 780 },
      ]);
      const first = await book(db, { lead_id: leadId, starts_at: MX_MONDAY });
      const other = await extraLead(db);
      const second = await book(db, {
        lead_id: other.leadId,
        starts_at: '2030-01-07T11:00:00-06:00',
      });

      const outcomes = await Promise.allSettled([
        update(db, { activity_id: first.activity_id, starts_at: '2030-01-07T12:00:00-06:00' }),
        update(db, { activity_id: second.activity_id, starts_at: '2030-01-07T12:00:00-06:00' }),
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
    });

    it('allows the assistant on a handoff lead, refuses paused/opted_out/trashed/discarded and force', async () => {
      const booked = await book(db, { lead_id: leadId, starts_at: MX_MONDAY });
      await expect(update(db, {
        activity_id: booked.activity_id,
        starts_at: '2030-01-07T10:15:00-06:00',
        force: true,
      }, accountA, assistantActor)).rejects.toMatchObject({ code: 'forbidden' });

      await db.update(leads).set({ assistantState: 'handoff' }).where(eq(leads.id, leadId));
      await expect(update(db, {
        activity_id: booked.activity_id,
        duration_minutes: 15,
      }, accountA, assistantActor)).resolves.toMatchObject({ activity_id: booked.activity_id });

      for (const assistantState of ['paused', 'opted_out']) {
        await db.update(leads).set({ assistantState }).where(eq(leads.id, leadId));
        await expect(update(db, {
          activity_id: booked.activity_id,
          note: 'nota',
        }, accountA, assistantActor)).rejects.toMatchObject({ code: 'forbidden' });
      }
      await db.update(leads).set({ assistantState: 'active', stage: 'trash' })
        .where(eq(leads.id, leadId));
      await expect(update(db, {
        activity_id: booked.activity_id,
        note: 'nota',
      }, accountA, assistantActor)).rejects.toMatchObject({ code: 'invalid_input', message: 'lead is trashed' });
      await db.update(leads).set({ stage: 'discarded' }).where(eq(leads.id, leadId));
      await expect(update(db, {
        activity_id: booked.activity_id,
        note: 'nota',
      }, accountA, assistantActor)).rejects.toMatchObject({ code: 'invalid_input', message: 'lead is discarded' });
    });
  });

  describe('appointment.cancel', () => {
    beforeEach(async () => {
      await setAvailability(db);
    });

    it('refuses an overlapping appointment and frees the slot after cancellation', async () => {
      const first = await book(db, {
        lead_id: leadId,
        starts_at: MX_MONDAY,
      });
      const other = await seedLead(db, {
        leadPhone: '+525512345694',
        leadEmail: 'overlap@example.com',
      });
      await expect(book(db, {
        lead_id: other.leadId,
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
        property_id: null,
        ref_source: null,
        ref_id: null,
      });

      await expect(book(db, {
        lead_id: leadId,
        starts_at: '2030-01-07T10:30:00-06:00',
        duration_minutes: 15,
      })).resolves.toMatchObject({ activity_id: expect.any(String) });
    });

    it('does not cancel an appointment from another account', async () => {
      const booked = await book(db, { lead_id: leadId, starts_at: MX_MONDAY });

      await expect(cancel(db, booked.activity_id, accountB))
        .rejects.toMatchObject({ code: 'invalid_input', message: 'appointment not found' });
      const [activity] = await db.select().from(activities).where(eq(activities.id, booked.activity_id));
      expect(activity?.status).toBe('scheduled');
    });

    it('cancels by ref and refuses a ref of another account', async () => {
      const booked = await book(db, {
        lead_id: leadId,
        starts_at: MX_MONDAY,
        ref_source: 'host-cal',
        ref_id: 'visit-ref-1',
      });

      await expect(executeCommand(db, 'appointment.cancel', {
        ref_source: 'host-cal',
        ref_id: 'visit-ref-1',
      }, context(accountB))).rejects.toMatchObject({
        code: 'invalid_input',
        message: 'appointment not found',
      });
      const [stillScheduled] = await db.select().from(activities)
        .where(eq(activities.id, booked.activity_id));
      expect(stillScheduled?.status).toBe('scheduled');

      const cancelled = await executeCommand(db, 'appointment.cancel', {
        ref_source: 'host-cal',
        ref_id: 'visit-ref-1',
        reason: 'el lead pidió cancelar',
      }, context(accountA)) as { activity_id: string };
      expect(cancelled).toEqual({ activity_id: booked.activity_id });
      const [row] = await db.select().from(activities)
        .where(eq(activities.id, booked.activity_id));
      expect(row?.status).toBe('cancelled');
      const [event] = await db.select().from(outbox)
        .where(eq(outbox.type, 'temari.appointment.cancelled.v1'));
      expect(event?.envelope.data).toMatchObject({
        activity_id: booked.activity_id,
        lead_id: leadId,
        property_id: null,
        ref_source: 'host-cal',
        ref_id: 'visit-ref-1',
      });
    });

    it('applies the lead-state rule to the assistant and refuses busy time', async () => {
      const booked = await book(db, { lead_id: leadId, starts_at: MX_MONDAY });
      await db.update(leads).set({ assistantState: 'handoff' }).where(eq(leads.id, leadId));
      await expect(executeCommand(db, 'appointment.cancel', {
        activity_id: booked.activity_id,
      }, context(accountA, assistantActor))).resolves.toEqual({ activity_id: booked.activity_id });

      const second = await book(db, { lead_id: leadId, starts_at: MX_MONDAY });
      for (const assistantState of ['paused', 'opted_out']) {
        await db.update(leads).set({ assistantState }).where(eq(leads.id, leadId));
        await expect(executeCommand(db, 'appointment.cancel', {
          activity_id: second.activity_id,
        }, context(accountA, assistantActor))).rejects.toMatchObject({ code: 'forbidden' });
      }
      const busy = await book(db, {
        starts_at: '2030-01-07T10:30:00-06:00',
        force: true,
      });
      await expect(executeCommand(db, 'appointment.cancel', {
        activity_id: busy.activity_id,
      }, context(accountA, assistantActor))).rejects.toMatchObject({ code: 'forbidden' });
    });
  });

  describe('appointment.outcome', () => {
    beforeEach(async () => {
      await setAvailability(db);
    });

    it('marks a started visit held and emits the completed event', async () => {
      const booked = await book(db, {
        lead_id: leadId,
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
        property_id: null,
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
        property_id: null,
        outcome: 'no_show',
        ref_source: null,
        ref_id: null,
      });
      // A host mirroring assistant state sees the resume; the worker ignores cause no_show.
      const resumed = await db.select().from(outbox)
        .where(eq(outbox.type, 'temari.lead.assistant_resumed.v1'));
      expect(resumed).toHaveLength(1);
      expect(resumed[0]?.envelope.data).toEqual({
        lead_id: handoff.leadId,
        ref_source: 'host',
        ref_id: 'lead-handoff',
        cause: 'no_show',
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
        starts_at: MX_MONDAY,
      });
      await cancel(db, cancelled.activity_id);
      const other = await seedLead(db, {
        leadPhone: '+525512345696',
        leadEmail: 'done-outcome@example.com',
      });
      const booked = await book(db, {
        lead_id: other.leadId,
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

    it('refuses an outcome for a booking with no lead', async () => {
      const busy = await book(db, { starts_at: MX_MONDAY, force: true });
      atNow('2030-01-07T10:05:00-06:00');

      await expect(outcome(db, { activity_id: busy.activity_id, outcome: 'held' }))
        .rejects.toMatchObject({
          code: 'invalid_input',
          message: 'appointment has no lead',
        });
      const [activity] = await db.select().from(activities)
        .where(eq(activities.id, busy.activity_id));
      expect(activity).toMatchObject({ status: 'scheduled', outcome: null });
      expect(await db.select().from(outbox)
        .where(eq(outbox.type, 'temari.appointment.completed.v1'))).toEqual([]);
    });
  });

  describe('appointment.list', () => {
    it('filters by status, lead, property and ref pair and returns the full item', async () => {
      const propA = await createProperty(db, { name: 'Casa Alfa' });
      const propB = await createProperty(db, { name: 'Casa Beta' });
      const otherLead = await extraLead(db);
      await db.update(leads).set({ name: 'Ana Lista' }).where(eq(leads.id, leadId));
      await db.update(leads).set({ name: 'Luis Lista' }).where(eq(leads.id, otherLead.leadId));

      const a = await book(db, {
        lead_id: leadId,
        starts_at: '2030-01-07T10:00:00-06:00',
        property_id: propA,
        ref_source: 'host-list',
        ref_id: 'list-a',
        note: 'visita A',
        metadata: { source: 'panel' },
        force: true,
      });
      const b = await book(db, {
        lead_id: otherLead.leadId,
        starts_at: '2030-01-07T11:00:00-06:00',
        property_id: propB,
        ref_source: 'host-list',
        ref_id: 'list-b',
        force: true,
      });
      const c = await book(db, {
        starts_at: '2030-01-07T12:00:00-06:00',
        force: true,
      });
      const d = await book(db, {
        lead_id: leadId,
        starts_at: '2030-01-08T10:00:00-06:00',
        property_id: propA,
        force: true,
      });
      await cancel(db, d.activity_id);
      const e = await book(db, {
        lead_id: leadId,
        starts_at: '2020-01-06T10:00:00-06:00',
        property_id: propB,
        force: true,
      });
      atNow('2020-01-06T10:05:00-06:00');
      await outcome(db, { activity_id: e.activity_id, outcome: 'held' });
      vi.useRealTimers();

      const all = await listAppointments(db, {});
      expect(all.items.map((item) => item.activity_id))
        .toEqual([e.activity_id, a.activity_id, b.activity_id, c.activity_id, d.activity_id]);
      expect(all.items.find((item) => item.activity_id === a.activity_id)).toMatchObject({
        activity_id: a.activity_id,
        lead_id: leadId,
        lead_name: 'Ana Lista',
        property_id: propA,
        property_name: 'Casa Alfa',
        status: 'scheduled',
        outcome: null,
        starts_at: '2030-01-07T16:00:00.000Z',
        ends_at: '2030-01-07T17:00:00.000Z',
        note: 'visita A',
        ref_source: 'host-list',
        ref_id: 'list-a',
        created_at: expect.any(String),
        updated_at: expect.any(String),
      });
      expect(all.items.find((item) => item.activity_id === a.activity_id))
        .not.toHaveProperty('metadata');
      expect(all.items.find((item) => item.activity_id === c.activity_id)).toMatchObject({
        lead_id: null,
        lead_name: null,
        property_id: null,
        property_name: null,
      });
      expect(all.items.find((item) => item.activity_id === e.activity_id)).toMatchObject({
        status: 'done',
        outcome: 'held',
      });

      const withMetadata = await listAppointments(db, { include_metadata: true });
      expect(withMetadata.items.find((item) => item.activity_id === a.activity_id)?.metadata)
        .toEqual({ source: 'panel' });

      expect((await listAppointments(db, { status: 'scheduled' })).items
        .map((item) => item.activity_id)).toEqual([a.activity_id, b.activity_id, c.activity_id]);
      expect((await listAppointments(db, { status: 'cancelled' })).items
        .map((item) => item.activity_id)).toEqual([d.activity_id]);
      expect((await listAppointments(db, { status: 'done' })).items
        .map((item) => item.activity_id)).toEqual([e.activity_id]);
      expect((await listAppointments(db, { lead_id: leadId })).items
        .map((item) => item.activity_id)).toEqual([e.activity_id, a.activity_id, d.activity_id]);
      expect((await listAppointments(db, { lead_id: otherLead.leadId })).items
        .map((item) => item.activity_id)).toEqual([b.activity_id]);
      expect((await listAppointments(db, { property_id: propA })).items
        .map((item) => item.activity_id)).toEqual([a.activity_id, d.activity_id]);
      expect((await listAppointments(db, { property_id: propB })).items
        .map((item) => item.activity_id)).toEqual([e.activity_id, b.activity_id]);
      expect((await listAppointments(db, {
        ref_source: 'host-list',
        ref_id: 'list-a',
      })).items.map((item) => item.activity_id)).toEqual([a.activity_id]);
      expect((await listAppointments(db, {
        ref_source: 'host-list',
        ref_id: 'missing',
      })).items).toEqual([]);
    });

    it('overlaps a time range and paginates with a cursor', async () => {
      const a = await book(db, {
        starts_at: '2030-01-07T10:00:00-06:00',
        force: true,
      });
      const b = await book(db, {
        starts_at: '2030-01-07T11:00:00-06:00',
        force: true,
      });
      const c = await book(db, {
        starts_at: '2030-01-07T12:00:00-06:00',
        force: true,
      });

      const overlap = await listAppointments(db, {
        from: '2030-01-07T10:30:00-06:00',
        to: '2030-01-07T12:00:00-06:00',
      });
      expect(overlap.items.map((item) => item.activity_id)).toEqual([a.activity_id, b.activity_id]);
      expect((await listAppointments(db, { from: '2030-01-07T11:30:00-06:00' })).items
        .map((item) => item.activity_id)).toEqual([b.activity_id, c.activity_id]);
      expect((await listAppointments(db, { to: '2030-01-07T11:00:00-06:00' })).items
        .map((item) => item.activity_id)).toEqual([a.activity_id]);

      const first = await listAppointments(db, { limit: 2 });
      expect(first.items.map((item) => item.activity_id)).toEqual([a.activity_id, b.activity_id]);
      expect(first.next_cursor).toEqual(expect.any(String));
      const second = await listAppointments(db, {
        limit: 2,
        cursor: first.next_cursor!,
      });
      expect(second.items.map((item) => item.activity_id)).toEqual([c.activity_id]);
      expect(second.next_cursor).toBeNull();
    });

    it('isolates accounts and lists only appointments', async () => {
      const a = await book(db, { starts_at: '2030-01-07T10:00:00-06:00', force: true });
      const foreign = await book(db, {
        starts_at: '2030-01-07T11:00:00-06:00',
        force: true,
      }, accountB);
      await executeCommand(db, 'call.log', {
        lead_id: leadId,
        started_at: '2030-01-07T09:00:00-06:00',
        direction: 'outbound',
      }, context(accountA));

      expect((await listAppointments(db, {}, accountA)).items
        .map((item) => item.activity_id)).toEqual([a.activity_id]);
      expect((await listAppointments(db, {}, accountB)).items
        .map((item) => item.activity_id)).toEqual([foreign.activity_id]);
    });
  });

  it('keeps non-appointment activities lead-bound and only appointments property-linked', async () => {
    const property = await createProperty(db, { name: 'Casa Check' });
    await expect(db.insert(activities).values({
      id: newId(),
      accountId: accountA,
      leadId: null,
      kind: 'call',
      status: 'scheduled',
      startsAt: new Date(MX_MONDAY),
      createdBy: apiKeyActor,
    })).rejects.toThrow();
    await expect(db.insert(activities).values({
      id: newId(),
      accountId: accountA,
      leadId,
      propertyId: property,
      kind: 'call',
      status: 'scheduled',
      startsAt: new Date(MX_MONDAY),
      createdBy: apiKeyActor,
    })).rejects.toThrow();
  });

  it('fails closed on both new tables when no account is set', async () => {
    await setAvailability(db);
    await book(db, { lead_id: leadId, starts_at: MX_MONDAY });

    await withSystem(db, async (tx) => {
      expect(await tx.select().from(activities)).toEqual([]);
      expect(await tx.select().from(agentAvailability)).toEqual([]);
    });
    await expect(withSystem(db, (tx) => tx.insert(activities).values({
      id: newId(),
      accountId: accountA,
      leadId,
      kind: 'appointment',
      status: 'scheduled',
      startsAt: new Date(MX_MONDAY),
      createdBy: apiKeyActor,
    }))).rejects.toThrow();
    await expect(withSystem(db, (tx) => tx.insert(agentAvailability).values({
      id: newId(),
      accountId: accountA,
      weekday: 1,
      startMinute: 600,
      endMinute: 660,
      timezone: 'America/Mexico_City',
    }))).rejects.toThrow();
    await expect(withAccount(db, accountB, (tx) => tx.insert(agentAvailability).values({
      id: newId(),
      accountId: accountA,
      weekday: 1,
      startMinute: 600,
      endMinute: 660,
      timezone: 'America/Mexico_City',
    }))).rejects.toThrow();
    await expect(withAccount(db, accountB, (tx) => tx.insert(activities).values({
      id: newId(),
      accountId: accountA,
      leadId,
      kind: 'appointment',
      status: 'scheduled',
      startsAt: new Date(MX_MONDAY),
      createdBy: apiKeyActor,
    }))).rejects.toThrow();
  });

  it('drops the activities account-user starts_at index', async () => {
    const index = await db.execute(sql`
      select indexdef from pg_indexes
      where schemaname = 'public' and indexname = 'activities_account_user_starts_at_idx'
    `);
    expect(index.rows).toEqual([]);
  });

  it('hides activities and availability from another account', async () => {
    await setAvailability(db);
    const booked = await book(db, { lead_id: leadId, starts_at: MX_MONDAY });

    expect(await withAccount(db, accountB, (tx) => tx.select().from(activities))).toEqual([]);
    expect(await withAccount(db, accountB, (tx) => tx.select().from(agentAvailability))).toEqual([]);
    await expect(book(db, {
      lead_id: leadId,
      starts_at: MX_MONDAY,
    }, accountB)).rejects.toMatchObject({ code: 'invalid_input', message: 'lead not found' });
    expect(await db.select().from(activities)).toHaveLength(1);
    expect((await db.select().from(activities))[0]?.id).toBe(booked.activity_id);
  });
});
