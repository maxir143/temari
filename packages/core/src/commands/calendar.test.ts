import { beforeEach, describe, expect, it } from 'vitest';
import { loadLeadCalendar } from '../calendar.ts';
import { findOpenSlots } from '../assistant/slots.ts';
import { DEFAULT_ASSISTANT_KNOBS } from '@temari/contracts';
import { seedLead, systemActor, context } from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { createTestAccount, createTestDb } from '../testing.ts';
import { executeCommand, type CommandContext } from '../pipeline.ts';
import { executeQuery } from '../queries/pipeline.ts';

let db: Db;
let accountA: string;
let leadCount = 0;

beforeEach(async () => {
  db = await createTestDb();
  accountA = (await createTestAccount(db)).accountId;
  leadCount = 0;
});

const MX_MONDAY = '2030-01-07T10:00:00-06:00';
const MX_MON_MORNING = [{ weekday: 1, start_minute: 600, end_minute: 780 }];
const MX_MON_HOUR = [{ weekday: 1, start_minute: 600, end_minute: 660 }];

function settingsCtx(scopes: CommandContext['scopes'] = ['connections:write']): CommandContext {
  return { accountId: accountA, actor: systemActor, correlationId: 'calendar_test', scopes };
}

async function newLead(): Promise<string> {
  leadCount += 1;
  const { leadId } = await seedLead(db, {
    accountId: accountA,
    leadPhone: `+5255${String(10_000_000 + leadCount)}`,
    leadEmail: null,
  });
  return leadId;
}

function setAvailability(slots = MX_MON_HOUR, timezone = 'America/Mexico_City') {
  return executeCommand(db, 'availability.set', { timezone, slots }, context(accountA));
}

function setCalendar(
  name: string,
  overrides: { timezone?: string; visit_capacity?: number; slots?: typeof MX_MON_HOUR } = {},
) {
  return executeCommand(db, 'calendar.set', {
    name,
    timezone: overrides.timezone ?? 'America/Mexico_City',
    visit_capacity: overrides.visit_capacity,
    slots: overrides.slots ?? MX_MON_HOUR,
  }, context(accountA)) as Promise<{ calendar_id: string; slots: number }>;
}

function book(input: Record<string, unknown>) {
  return executeCommand(db, 'appointment.book', input, context(accountA)) as Promise<{
    activity_id: string;
    starts_at: string;
  }>;
}

function listAppointments(input: Record<string, unknown> = {}) {
  return executeQuery(db, 'appointment.list', input, context(accountA)) as Promise<{
    items: Array<{
      activity_id: string;
      calendar: string | null;
      mode: string;
      meeting_url: string | null;
    }>;
  }>;
}

async function pinLeadToCalendar(leadId: string, calendar: string): Promise<void> {
  const config = await executeCommand(db, 'assistant_config.create', {
    knobs: { ...DEFAULT_ASSISTANT_KNOBS, calendar },
  }, settingsCtx()) as { config_id: string };
  const session = await executeCommand(db, 'conversation.ensure', {
    lead_id: leadId,
  }, context(accountA, systemActor)) as { conversation_id: string };
  await executeCommand(db, 'conversation.assistant_repin', {
    conversation_id: session.conversation_id,
    config_id: config.config_id,
  }, settingsCtx());
}

describe('named calendars', () => {
  it('two calendars at the same hour do not block each other', async () => {
    await setAvailability();
    await setCalendar('fractional');

    await book({ lead_id: await newLead(), starts_at: MX_MONDAY });
    await book({ lead_id: await newLead(), starts_at: MX_MONDAY, calendar: 'fractional' });
    await expect(book({ lead_id: await newLead(), starts_at: MX_MONDAY }))
      .rejects.toThrow('slot taken');
  });

  it('counts capacity per calendar', async () => {
    const building = await setCalendar('building', { visit_capacity: 2, slots: MX_MON_HOUR });
    const search = {
      from: new Date(MX_MONDAY),
      until: new Date('2030-01-07T18:00:00-06:00'),
      calendarId: building.calendar_id,
    };
    expect(await findOpenSlots(db, accountA, search)).toHaveLength(1);

    await book({ lead_id: await newLead(), starts_at: MX_MONDAY, calendar: 'building' });
    await book({ lead_id: await newLead(), starts_at: MX_MONDAY, calendar: 'building' });
    await expect(book({ lead_id: await newLead(), starts_at: MX_MONDAY, calendar: 'building' }))
      .rejects.toThrow('slot taken');
    expect(await findOpenSlots(db, accountA, search)).toHaveLength(0);
  });

  it('books a visit in the hours of its own timezone on a Mexico account', async () => {
    await setAvailability();
    await setCalendar('madrid', {
      timezone: 'Europe/Madrid',
      slots: [{ weekday: 2, start_minute: 600, end_minute: 660 }],
    });

    const booked = await book({
      lead_id: await newLead(),
      starts_at: '2030-01-08T10:00:00+01:00',
      calendar: 'madrid',
    });
    expect(booked.starts_at).toBe('2030-01-08T09:00:00.000Z');
    await expect(book({ lead_id: await newLead(), starts_at: '2030-01-08T09:00:00.000Z' }))
      .rejects.toThrow('outside availability');
  });

  it('books by local wall clock on a DST change day', async () => {
    await setCalendar('madrid', {
      timezone: 'Europe/Madrid',
      slots: [{ weekday: 0, start_minute: 600, end_minute: 660 }],
    });

    const booked = await book({
      lead_id: await newLead(),
      starts_at: '2030-03-31T10:00:00+02:00',
      calendar: 'madrid',
    });
    expect(booked.starts_at).toBe('2030-03-31T08:00:00.000Z');
  });

  it('picks the pinned agent calendar when the booking names none', async () => {
    await setAvailability();
    await setCalendar('fractional');
    const pinned = await newLead();
    await pinLeadToCalendar(pinned, 'fractional');

    const booked = await book({ lead_id: pinned, starts_at: MX_MONDAY });
    await book({ lead_id: await newLead(), starts_at: MX_MONDAY });
    await expect(book({ lead_id: await newLead(), starts_at: MX_MONDAY, calendar: 'fractional' }))
      .rejects.toThrow('slot taken');

    const items = (await listAppointments({ lead_id: pinned })).items;
    expect(items.map((item) => item.activity_id)).toEqual([booked.activity_id]);
    expect(items[0]!.calendar).toBe('fractional');
    expect(await loadLeadCalendar(db, accountA, pinned)).toMatchObject({
      name: 'fractional',
      visitCapacity: 1,
    });
  });

  it('refuses an unknown calendar on an agent config and on a booking', async () => {
    await expect(executeCommand(db, 'assistant_config.create', {
      knobs: { ...DEFAULT_ASSISTANT_KNOBS, calendar: 'ghost' },
    }, settingsCtx())).rejects.toThrow('calendar not found');
    await expect(book({ lead_id: await newLead(), starts_at: MX_MONDAY, calendar: 'ghost' }))
      .rejects.toThrow('calendar not found');
  });

  it('refuses delete while an agent config uses the calendar', async () => {
    await setCalendar('building');
    await executeCommand(db, 'assistant_config.create', {
      knobs: { ...DEFAULT_ASSISTANT_KNOBS, calendar: 'building' },
    }, settingsCtx());

    await expect(executeCommand(db, 'calendar.delete', { name: 'building' }, context(accountA)))
      .rejects.toMatchObject({ code: 'conflict' });
  });

  it('refuses delete while a future scheduled appointment sits on the calendar', async () => {
    await setCalendar('building');
    await book({ lead_id: await newLead(), starts_at: MX_MONDAY, calendar: 'building' });

    await expect(executeCommand(db, 'calendar.delete', { name: 'building' }, context(accountA)))
      .rejects.toMatchObject({ code: 'conflict' });
  });

  it('deletes an unused calendar and its slots', async () => {
    await setCalendar('spare');
    expect(await executeQuery(db, 'calendar.list', {}, context(accountA)))
      .toMatchObject({ items: [{ name: 'spare', visit_capacity: 1 }] });

    await executeCommand(db, 'calendar.delete', { name: 'spare' }, context(accountA));
    expect(await executeQuery(db, 'calendar.list', {}, context(accountA)))
      .toMatchObject({ items: [] });
  });

  it('keeps a moved visit on its calendar', async () => {
    await setAvailability();
    await setCalendar('fractional', {
      slots: [{ weekday: 1, start_minute: 600, end_minute: 840 }],
    });
    const booked = await book({
      lead_id: await newLead(),
      starts_at: MX_MONDAY,
      calendar: 'fractional',
    });

    await executeCommand(db, 'appointment.update', {
      activity_id: booked.activity_id,
      starts_at: '2030-01-07T13:00:00-06:00',
    }, context(accountA));

    const items = (await listAppointments({ calendar: 'fractional' })).items;
    expect(items.map((item) => item.activity_id)).toEqual([booked.activity_id]);
  });
});

describe('meeting mode', () => {
  it('stores an online link and refuses a link on in_person', async () => {
    await setAvailability(MX_MON_MORNING);
    const online = await book({
      lead_id: await newLead(),
      starts_at: MX_MONDAY,
      mode: 'online',
      meeting_url: 'https://meet.example.com/visit-1',
    });
    await book({ lead_id: await newLead(), starts_at: '2030-01-07T11:00:00-06:00', mode: 'online' });
    await expect(book({
      lead_id: await newLead(),
      starts_at: '2030-01-07T12:00:00-06:00',
      meeting_url: 'https://meet.example.com/visit-2',
    })).rejects.toThrow('meeting_url needs online mode');
    await expect(book({
      lead_id: await newLead(),
      starts_at: '2030-01-07T12:00:00-06:00',
      mode: 'online',
      meeting_url: 'http://meet.example.com/visit-2',
    })).rejects.toThrow();

    const items = (await listAppointments()).items;
    expect(items).toHaveLength(2);
    expect(items.find((item) => item.activity_id === online.activity_id)).toMatchObject({
      mode: 'online',
      meeting_url: 'https://meet.example.com/visit-1',
    });
  });

  it('clears the link when a visit moves to in_person and refuses a link there', async () => {
    await setAvailability(MX_MON_MORNING);
    const booked = await book({
      lead_id: await newLead(),
      starts_at: MX_MONDAY,
      mode: 'online',
      meeting_url: 'https://meet.example.com/visit-1',
    });

    await expect(executeCommand(db, 'appointment.update', {
      activity_id: booked.activity_id,
      mode: 'in_person',
      meeting_url: 'https://meet.example.com/visit-2',
    }, context(accountA))).rejects.toThrow('meeting_url needs online mode');

    await executeCommand(db, 'appointment.update', {
      activity_id: booked.activity_id,
      mode: 'in_person',
    }, context(accountA));
    expect((await listAppointments()).items[0]).toMatchObject({
      mode: 'in_person',
      meeting_url: null,
    });
  });
});
