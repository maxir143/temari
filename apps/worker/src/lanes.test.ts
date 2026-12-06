import { EventEnvelope, type EventEnvelope as Envelope } from '@temari/contracts';
import { newId, type Db } from '@temari/core';
import { createTestDb, schema } from '@temari/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mailer, Mail } from './email.ts';
import { createLaneSubscribers } from './lanes.ts';

const accountId = '018f0000-0000-7000-8000-00000000000a';
const otherAccount = '018f0000-0000-7000-8000-00000000000b';
const emails = {
  owner: 'Juana94@corpfolder.com',
  admin: 'Soledad.OrdonezAlarcon31@nearbpo.com',
  agent: 'Gael_ArroyoQuintana@nearbpo.com',
  other: 'Mariano23@hotmail.com',
};
const probeAt = '2026-12-04T00:15:00.000Z';
const rawError = 'Bearer secret123 provider said webhook delivery failed with status 503';

function envelope(type: string, lane: string, source = accountId): Envelope {
  return EventEnvelope.parse({
    specversion: '1.0',
    id: newId(),
    type,
    source: `temari/accounts/${source}`,
    subject: `lane/${lane}`,
    time: '2026-12-04T00:00:00.000Z',
    data: type === 'temari.lane.opened.v1'
      ? { lane, opened_at: '2026-12-04T00:00:00.000Z', probe_at: probeAt, last_error: rawError }
      : { lane, closed_by: 'resume' },
    temariactor: { type: 'system', id: 'outbox_lanes' },
    temaricorrelation: 'cmd_test',
  });
}

describe('lane alerts', () => {
  let db: Db;
  let mails: Mail[];
  let mailer: Mailer;

  beforeEach(async () => {
    vi.restoreAllMocks();
    db = await createTestDb();
    await db.insert(schema.accounts).values([
      { id: accountId, name: 'A', country: 'MX', timezone: 'America/Mexico_City' },
      { id: otherAccount, name: 'B', country: 'MX', timezone: 'America/Mexico_City' },
    ]);
    const members = [
      { account: accountId, role: 'owner', email: emails.owner },
      { account: accountId, role: 'admin', email: emails.admin },
      { account: accountId, role: 'agent', email: emails.agent },
      { account: otherAccount, role: 'owner', email: emails.other },
    ];
    for (const member of members) {
      const userId = newId();
      await db.insert(schema.users).values({ id: userId, email: member.email });
      await db.insert(schema.memberships).values({
        accountId: member.account, userId, role: member.role,
      });
    }
    mails = [];
    mailer = { send: async (mail) => { mails.push(mail); } };
  }, 30_000);

  it('mails only owners and admins once per opening, without vendor error text', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const opened = envelope('temari.lane.opened.v1', 'send:conn-1');
    const subs = createLaneSubscribers({ db, mailer });

    await subs['temari.lane.opened.v1']?.[0]!(opened);

    expect(mails.map((mail) => mail.to).sort()).toEqual([emails.admin, emails.owner].sort());
    expect(mails[0]).toMatchObject({ subject: 'Algunos eventos están en pausa' });
    expect(mails.map((mail) => mail.idempotencyKey).sort()).toEqual(
      mails.map((mail) => `${opened.id}:${mail.to}`).sort(),
    );
    expect(new Set(mails.map((mail) => mail.idempotencyKey)).size).toBe(2);
    for (const mail of mails) {
      expect(mail.text).toContain('envío');
      expect(mail.text).toContain(probeAt);
      expect(mail.text).toContain('No se pierde ningún dato');
      expect(mail.text).toContain('panel');
      expect(mail.text).toContain('administrador de la plataforma');
      expect(mail.text).not.toContain(rawError);
      expect(mail.text).not.toContain('Bearer');
      expect(mail.text).not.toContain('503');
    }
    expect(log).toHaveBeenCalledWith(JSON.stringify({
      event: 'temari.lane.opened.v1',
      account_id: accountId,
      lane: 'send:conn-1',
      state: 'open',
    }));
  });

  it.each([
    ['ingest:conn-2', 'ingesta'],
    ['webhook:sub-3', 'webhook'],
  ])('names the %s lane kind as %s in Spanish', async (lane, label) => {
    await createLaneSubscribers({ db, mailer })['temari.lane.opened.v1']?.[0]!(
      envelope('temari.lane.opened.v1', lane),
    );
    expect(mails.map((mail) => mail.text)).toEqual([
      expect.stringContaining(label),
      expect.stringContaining(label),
    ]);
  });

  it('logs a closed lane without emailing anyone', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const closed = envelope('temari.lane.closed.v1', 'send:conn-1');

    await createLaneSubscribers({ db, mailer })['temari.lane.closed.v1']?.[0]!(closed);

    expect(mails).toEqual([]);
    expect(log).toHaveBeenCalledWith(JSON.stringify({
      event: 'temari.lane.closed.v1',
      account_id: accountId,
      lane: 'send:conn-1',
      state: 'closed',
    }));
  });

  it('ignores a lane event with no account', async () => {
    await createLaneSubscribers({ db, mailer })['temari.lane.opened.v1']?.[0]!(
      EventEnvelope.parse({
        ...envelope('temari.lane.opened.v1', 'send:conn-1'),
        source: 'temari/system',
      }),
    );
    expect(mails).toEqual([]);
  });
});
