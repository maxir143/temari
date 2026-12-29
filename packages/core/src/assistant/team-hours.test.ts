import { DEFAULT_ASSISTANT_KNOBS } from '@temari/contracts';
import { beforeEach, describe, expect, it } from 'vitest';
import { seedLead, systemActor, context } from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { executeCommand, type CommandContext } from '../pipeline.ts';
import { createTestAccount, createTestDb } from '../testing.ts';
import { nextTeamOpenAt } from './team-hours.ts';

let db: Db;
let accountId: string;
let leadCount = 0;

beforeEach(async () => {
  db = await createTestDb();
  accountId = (await createTestAccount(db)).accountId;
  leadCount = 0;
});

// Monday 09:00-13:00 in Madrid; the account default is Monday 10:00-11:00 in Mexico City.
const MADRID_MON = [{ weekday: 1, start_minute: 540, end_minute: 780 }];
const MX_MON_HOUR = [{ weekday: 1, start_minute: 600, end_minute: 660 }];

function settingsCtx(): CommandContext {
  return { accountId, actor: systemActor, correlationId: 'team_hours_test', scopes: ['connections:write'] };
}

async function newLead(): Promise<string> {
  leadCount += 1;
  const { leadId } = await seedLead(db, {
    accountId,
    leadPhone: `+5255${String(20_000_000 + leadCount)}`,
    leadEmail: null,
  });
  return leadId;
}

async function pinToCalendar(leadId: string, calendar: string): Promise<void> {
  const config = await executeCommand(db, 'assistant_config.create', {
    knobs: { ...DEFAULT_ASSISTANT_KNOBS, calendar },
  }, settingsCtx()) as { config_id: string };
  const session = await executeCommand(db, 'conversation.ensure', {
    lead_id: leadId,
  }, context(accountId, systemActor)) as { conversation_id: string };
  await executeCommand(db, 'conversation.assistant_repin', {
    conversation_id: session.conversation_id,
    config_id: config.config_id,
  }, settingsCtx());
}

function setDefaultAvailability(slots = MX_MON_HOUR) {
  return executeCommand(db, 'availability.set', { timezone: 'America/Mexico_City', slots }, context(accountId));
}

function setCalendar(name: string, timezone: string, slots = MADRID_MON) {
  return executeCommand(db, 'calendar.set', { name, timezone, slots }, context(accountId));
}

describe('nextTeamOpenAt', () => {
  it('reads the named calendar hours in its own timezone, not the default calendar', async () => {
    await setDefaultAvailability();
    await setCalendar('madrid', 'Europe/Madrid');
    const lead = await newLead();
    await pinToCalendar(lead, 'madrid');

    // Monday 14:00 Madrid, after the 13:00 close: the next opening is Monday 14 at 09:00 Madrid.
    expect(await nextTeamOpenAt(db, accountId, lead, new Date('2030-01-07T13:00:00.000Z'))).toEqual({
      startsAt: new Date('2030-01-14T08:00:00.000Z'),
      timezone: 'Europe/Madrid',
    });
  });

  it('returns null inside the named calendar hours', async () => {
    await setDefaultAvailability();
    await setCalendar('madrid', 'Europe/Madrid');
    const lead = await newLead();
    await pinToCalendar(lead, 'madrid');

    // Monday 09:30 Madrid is inside, although the default calendar is closed then.
    expect(await nextTeamOpenAt(db, accountId, lead, new Date('2030-01-07T08:30:00.000Z'))).toBeNull();
  });

  it('keeps the local opening time across the spring DST change', async () => {
    await setCalendar('madrid', 'Europe/Madrid', [{ weekday: 0, start_minute: 540, end_minute: 600 }]);
    const lead = await newLead();
    await pinToCalendar(lead, 'madrid');

    // Sunday 31 March 2030 09:00 Madrid is already CEST (UTC+2), so 07:00Z.
    expect(await nextTeamOpenAt(db, accountId, lead, new Date('2030-03-30T12:00:00.000Z'))).toEqual({
      startsAt: new Date('2030-03-31T07:00:00.000Z'),
      timezone: 'Europe/Madrid',
    });
  });

  it('returns null when the lead calendar has no hours', async () => {
    const lead = await newLead();

    expect(await nextTeamOpenAt(db, accountId, lead, new Date('2030-01-07T13:00:00.000Z'))).toBeNull();
  });
});
