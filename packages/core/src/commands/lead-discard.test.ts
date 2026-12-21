import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  accountA,
  apiKeyActor,
  assistantActor,
  context,
  freshDb,
  integrationActor,
  seedLead,
  systemActor,
  userActor,
} from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { leads, outbox } from '../db/schema.ts';
import { executeCommand } from '../pipeline.ts';

async function stageOf(db: Db, leadId: string): Promise<string | undefined> {
  const [lead] = await db.select({ stage: leads.stage }).from(leads).where(eq(leads.id, leadId));
  return lead?.stage;
}

async function stageChanges(db: Db): Promise<unknown[]> {
  const rows = await db.select({ envelope: outbox.envelope })
    .from(outbox)
    .where(eq(outbox.type, 'temari.lead.stage_changed.v1'));
  return rows.map((row) => (row.envelope as { data: unknown }).data);
}

describe('lead.discard', () => {
  it('refuses a missing, blank or too long reason', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    for (const reason of [undefined, '', '   ', 'x'.repeat(501)]) {
      await expect(executeCommand(
        db, 'lead.discard', { lead_id: leadId, reason }, context(accountA, assistantActor),
      )).rejects.toMatchObject({ code: 'invalid_input' });
    }
    expect(await stageOf(db, leadId)).toBe('new');
    expect(await stageChanges(db)).toEqual([]);
  });

  it.each([
    ['assistant', assistantActor],
    ['user', userActor],
    ['api_key', apiKeyActor],
  ] as const)('discards from new, contacted and appointment for %s with reason', async (_type, actor) => {
    for (const from of ['new', 'contacted', 'appointment'] as const) {
      const db = await freshDb();
      const { leadId } = await seedLead(db);
      await db.update(leads).set({ stage: from }).where(eq(leads.id, leadId));

      await expect(executeCommand(
        db, 'lead.discard', { lead_id: leadId, reason: 'no es para él' },
        context(accountA, actor),
      )).resolves.toEqual({ lead_id: leadId });

      expect(await stageOf(db, leadId)).toBe('discarded');
      expect(await stageChanges(db)).toEqual([
        { lead_id: leadId, ref_source: null, ref_id: null, from, to: 'discarded', reason: 'no es para él' },
      ]);
    }
  });

  it('refuses non-write actors and a trashed lead', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    for (const actor of [integrationActor, systemActor]) {
      await expect(executeCommand(
        db, 'lead.discard', { lead_id: leadId, reason: 'sin interés' },
        context(accountA, actor),
      )).rejects.toMatchObject({ code: 'forbidden' });
    }
    await db.update(leads).set({ stage: 'trash' }).where(eq(leads.id, leadId));
    await expect(executeCommand(
      db, 'lead.discard', { lead_id: leadId, reason: 'sin interés' },
      context(accountA, userActor),
    )).rejects.toMatchObject({ code: 'invalid_input' });
    expect(await stageOf(db, leadId)).toBe('trash');
  });

  it('is a no-op with no event on a same-stage discarded write and keeps assistant state', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db, { assistantState: 'paused' });
    await executeCommand(
      db, 'lead.discard', { lead_id: leadId, reason: 'no es para él' },
      context(accountA, assistantActor),
    );
    await executeCommand(
      db, 'lead.discard', { lead_id: leadId, reason: 'otra vez' },
      context(accountA, assistantActor),
    );
    expect(await stageChanges(db)).toHaveLength(1);
    const [lead] = await db.select().from(leads).where(eq(leads.id, leadId));
    expect(lead).toMatchObject({ stage: 'discarded', assistantState: 'paused' });
  });

  it('reopens a discarded lead to new for user or api_key only', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await executeCommand(
      db, 'lead.discard', { lead_id: leadId, reason: 'no es para él' },
      context(accountA, assistantActor),
    );

    for (const actor of [assistantActor, systemActor]) {
      await expect(executeCommand(
        db, 'lead.reopen', { lead_id: leadId }, context(accountA, actor),
      )).rejects.toMatchObject({ code: 'forbidden' });
    }
    await expect(executeCommand(
      db, 'lead.reopen', { lead_id: leadId }, context(accountA, apiKeyActor),
    )).resolves.toEqual({ lead_id: leadId });
    expect(await stageOf(db, leadId)).toBe('new');
    expect(await stageChanges(db)).toEqual([
      { lead_id: leadId, ref_source: null, ref_id: null, from: 'new', to: 'discarded', reason: 'no es para él' },
      { lead_id: leadId, ref_source: null, ref_id: null, from: 'discarded', to: 'new' },
    ]);
  });

  it('refuses automated replies on a discarded lead while human replies still work', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await executeCommand(
      db, 'lead.discard', { lead_id: leadId, reason: 'no es para él' },
      context(accountA, assistantActor),
    );

    await expect(executeCommand(
      db, 'message.reply', { lead_id: leadId, body: 'Hola de nuevo' },
      context(accountA, assistantActor),
    )).rejects.toMatchObject({ code: 'forbidden', message: 'lead is discarded' });
    await expect(executeCommand(
      db, 'message.reply', { lead_id: leadId, body: 'Hola, te escribo yo' },
      context(accountA, userActor),
    )).resolves.toMatchObject({ message_id: expect.any(String) });
  });
});
