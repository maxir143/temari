import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  accountA,
  assistantActor,
  context,
  freshDb,
  operatorActor,
  seedLead,
  userActor,
} from '../conversations/test-support.ts';
import { activities, leads, outbox } from '../db/schema.ts';
import { executeCommand } from '../pipeline.ts';

const STARTED_AT = '2026-06-15T15:30:00.000-06:00';

describe('call.log', () => {
  it('requires a lead', async () => {
    const db = await freshDb();
    await expect(executeCommand(db, 'call.log', {
      started_at: STARTED_AT,
      direction: 'outbound',
    }, context(accountA, userActor))).rejects.toMatchObject({ code: 'invalid_input' });
  });
  it('stores a done call with ends_at from duration and leaves outbox empty', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await db.update(leads).set({ stage: 'contacted' }).where(eq(leads.id, leadId));

    const logged = await executeCommand(db, 'call.log', {
      lead_id: leadId,
      started_at: STARTED_AT,
      duration_seconds: 180,
      direction: 'outbound',
      performed_by: 'Ana Torres',
      note: 'Hablamos del precio y la visita.',
    }, context(accountA, userActor)) as { activity_id: string; created: boolean };

    expect(logged.created).toBe(true);
    const [stored] = await db.select().from(activities)
      .where(eq(activities.id, logged.activity_id));
    const startsAt = new Date(STARTED_AT);
    expect(stored).toMatchObject({
      accountId: accountA,
      leadId,
      kind: 'call',
      status: 'done',
      direction: 'outbound',
      performedBy: 'Ana Torres',
      note: 'Hablamos del precio y la visita.',
      outcome: null,
      createdBy: userActor,
    });
    expect(stored?.startsAt.toISOString()).toBe(startsAt.toISOString());
    expect(stored?.endsAt?.toISOString())
      .toBe(new Date(startsAt.getTime() + 180_000).toISOString());
    const [lead] = await db.select().from(leads).where(eq(leads.id, leadId));
    expect(lead).toMatchObject({ stage: 'contacted', assistantState: 'active' });
    expect(await db.select().from(outbox)).toEqual([]);
  });

  it('stores a logged call without duration with ends_at null', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    const logged = await executeCommand(db, 'call.log', {
      lead_id: leadId,
      started_at: STARTED_AT,
      direction: 'inbound',
    }, context(accountA, userActor)) as { activity_id: string; created: boolean };

    const [stored] = await db.select().from(activities)
      .where(eq(activities.id, logged.activity_id));
    expect(stored).toMatchObject({
      kind: 'call',
      status: 'done',
      direction: 'inbound',
      performedBy: null,
      note: null,
      endsAt: null,
    });
  });

  it('dedupes a repeated ref and returns the existing activity with created false', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const input = {
      lead_id: leadId,
      started_at: STARTED_AT,
      duration_seconds: 300,
      direction: 'outbound' as const,
      ref_source: 'host-calls',
      ref_id: 'call-1',
    };

    const first = await executeCommand(
      db, 'call.log', input, context(accountA, userActor),
    ) as { activity_id: string; created: boolean };
    const second = await executeCommand(
      db, 'call.log', input, context(accountA, userActor),
    ) as { activity_id: string; created: boolean };

    expect(first.created).toBe(true);
    expect(second).toEqual({ activity_id: first.activity_id, created: false });
    expect(await db.select().from(activities)).toHaveLength(1);
    expect(await db.select().from(outbox)).toEqual([]);
  });

  it('forbids an assistant actor and stores nothing', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    await expect(executeCommand(db, 'call.log', {
      lead_id: leadId,
      started_at: STARTED_AT,
      direction: 'outbound',
      note: 'El asistente intenta registrar una llamada.',
    }, context(accountA, assistantActor))).rejects.toMatchObject({ code: 'forbidden' });
    expect(await db.select().from(activities)).toEqual([]);
  });

  it('accepts an operator actor', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    const logged = await executeCommand(db, 'call.log', {
      lead_id: leadId,
      started_at: STARTED_AT,
      duration_seconds: 60,
      direction: 'inbound',
    }, context(accountA, operatorActor)) as { activity_id: string; created: boolean };

    expect(logged.created).toBe(true);
    const [stored] = await db.select().from(activities)
      .where(eq(activities.id, logged.activity_id));
    expect(stored?.createdBy).toEqual(operatorActor);
  });
});
