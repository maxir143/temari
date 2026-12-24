import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  accountA,
  assistantActor,
  context,
  freshDb,
  operatorActor,
  seedLead,
  systemActor,
  userActor,
} from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { conversations, leads, outbox } from '../db/schema.ts';
import { newId } from '../ids.ts';
import { executeCommand } from '../pipeline.ts';

async function sessionOf(db: Db, leadId: string) {
  const [row] = await db.select().from(conversations).where(and(
    eq(conversations.accountId, accountA),
    eq(conversations.leadId, leadId),
  ));
  return row;
}

async function seedSession(db: Db) {
  const { leadId } = await seedLead(db);
  const oldUpdatedAt = new Date('2026-12-01T10:00:00.000Z');
  const conversationId = newId();
  await db.insert(conversations).values({
    id: conversationId,
    accountId: accountA,
    leadId,
    channel: 'chat',
    updatedAt: oldUpdatedAt,
  });
  return { leadId, conversationId, oldUpdatedAt };
}

describe('message.typing', () => {
  it('sets a timestamp 10 seconds ahead without events, lead changes or updated_at bump', async () => {
    const db = await freshDb();
    const { leadId, oldUpdatedAt } = await seedSession(db);
    const before = Date.now();

    const output = await executeCommand(db, 'message.typing', {
      lead_id: leadId,
      state: 'typing',
    }, context(accountA, userActor));

    expect(output).toEqual({});
    const session = await sessionOf(db, leadId);
    expect(session?.typingUntil).toBeInstanceOf(Date);
    expect(session!.typingUntil!.getTime() - before).toBeGreaterThanOrEqual(9_000);
    expect(session!.typingUntil!.getTime() - before).toBeLessThanOrEqual(11_000);
    expect(session?.updatedAt.getTime()).toBe(oldUpdatedAt.getTime());
    expect(await db.select().from(outbox)).toEqual([]);
    const [lead] = await db.select().from(leads).where(eq(leads.id, leadId));
    expect(lead).toMatchObject({ stage: 'new', assistantState: 'active' });
  });

  it('accepts recording and lets operator clear it with stopped', async () => {
    const db = await freshDb();
    const { leadId } = await seedSession(db);

    await executeCommand(db, 'message.typing', {
      lead_id: leadId,
      state: 'recording',
    }, context(accountA, userActor));
    expect((await sessionOf(db, leadId))?.typingUntil).toBeInstanceOf(Date);

    await executeCommand(db, 'message.typing', {
      lead_id: leadId,
      state: 'stopped',
    }, context(accountA, operatorActor));
    expect((await sessionOf(db, leadId))?.typingUntil).toBeNull();
  });

  it('succeeds with nothing written when the lead has no session', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    await expect(executeCommand(db, 'message.typing', {
      lead_id: leadId,
      state: 'typing',
    }, context(accountA, userActor))).resolves.toEqual({});
    expect(await db.select().from(conversations)).toEqual([]);
    expect(await db.select().from(outbox)).toEqual([]);
  });

  it('refuses assistant and system actors', async () => {
    const db = await freshDb();
    const { leadId } = await seedSession(db);

    await expect(executeCommand(db, 'message.typing', {
      lead_id: leadId, state: 'typing',
    }, context(accountA, assistantActor))).rejects.toMatchObject({ code: 'forbidden' });
    await expect(executeCommand(db, 'message.typing', {
      lead_id: leadId, state: 'typing',
    }, context(accountA, systemActor))).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('clears the signal on a new inbound', async () => {
    const db = await freshDb();
    const { leadId } = await seedSession(db);
    await executeCommand(db, 'message.typing', {
      lead_id: leadId, state: 'typing',
    }, context(accountA, userActor));
    expect((await sessionOf(db, leadId))?.typingUntil).toBeInstanceOf(Date);

    await executeCommand(db, 'message.receive', {
      lead_id: leadId,
      body: 'Ya escribí',
      channel: 'chat',
    }, context(accountA, userActor));
    expect((await sessionOf(db, leadId))?.typingUntil).toBeNull();
  });

  it('keeps the survivor signal on lead.merge', async () => {
    const db = await freshDb();
    const survivor = await seedLead(db, { leadPhone: '+525512345601', leadEmail: null });
    const merged = await seedLead(db, { leadPhone: '+525512345602', leadEmail: null });
    const survivorUntil = new Date('2026-12-20T10:00:10.000Z');
    const mergedUntil = new Date('2026-12-20T10:00:20.000Z');
    await db.insert(conversations).values([
      {
        id: newId(), accountId: accountA, leadId: survivor.leadId,
        channel: 'chat', typingUntil: survivorUntil,
      },
      {
        id: newId(), accountId: accountA, leadId: merged.leadId,
        channel: 'chat', typingUntil: mergedUntil,
      },
    ]);

    await executeCommand(db, 'lead.merge', {
      lead_id: survivor.leadId,
      merged_lead_id: merged.leadId,
    }, context(accountA, userActor));

    expect((await sessionOf(db, survivor.leadId))?.typingUntil?.getTime())
      .toBe(survivorUntil.getTime());
  });
});
