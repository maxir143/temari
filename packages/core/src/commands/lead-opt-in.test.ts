import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  accountA,
  apiKeyActor,
  assistantActor,
  context,
  freshDb,
  seedLead,
  operatorActor,
  userActor,
} from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { leads, outbox } from '../db/schema.ts';
import { executeCommand } from '../pipeline.ts';

async function eventsOf(db: Db, type: string): Promise<unknown[]> {
  const rows = await db.select({ envelope: outbox.envelope })
    .from(outbox)
    .where(eq(outbox.type, type));
  return rows.map((row) => (row.envelope as { data: unknown }).data);
}

async function stateOf(db: Db, leadId: string): Promise<string | undefined> {
  const [lead] = await db.select({ state: leads.assistantState })
    .from(leads)
    .where(eq(leads.id, leadId));
  return lead?.state;
}

describe('lead.opt_in', () => {
  it.each([
    ['operator', operatorActor],
    ['api_key', apiKeyActor],
  ] as const)('restores active state and emits the reason for %s', async (_type, actor) => {
    const db = await freshDb();
    const { leadId } = await seedLead(db, { assistantState: 'opted_out' });
    const reason = 'El lead volvió a dar consentimiento';

    await expect(executeCommand(
      db, 'lead.opt_in', { lead_id: leadId, reason }, context(accountA, actor),
    )).resolves.toEqual({ lead_id: leadId });

    expect(await stateOf(db, leadId)).toBe('active');
    expect(await eventsOf(db, 'temari.lead.opted_in.v1')).toEqual([
      { lead_id: leadId, ref_source: null, ref_id: null, reason },
    ]);
  });

  it('refuses an assistant actor', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db, { assistantState: 'opted_out' });

    await expect(executeCommand(
      db, 'lead.opt_in', { lead_id: leadId, reason: 'consentimiento' },
      context(accountA, assistantActor),
    )).rejects.toMatchObject({ code: 'forbidden' });

    expect(await stateOf(db, leadId)).toBe('opted_out');
    expect(await eventsOf(db, 'temari.lead.opted_in.v1')).toEqual([]);
  });

  it('refuses a lead that is not opted_out', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    await expect(executeCommand(
      db, 'lead.opt_in', { lead_id: leadId, reason: 'consentimiento' },
      context(accountA, userActor),
    )).rejects.toMatchObject({ code: 'invalid_input', message: 'lead not opted_out' });

    expect(await stateOf(db, leadId)).toBe('active');
    expect(await eventsOf(db, 'temari.lead.opted_in.v1')).toEqual([]);
  });

  it('refuses a missing, blank or too long reason', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db, { assistantState: 'opted_out' });

    for (const reason of [undefined, '', '   ', 'x'.repeat(501)]) {
      await expect(executeCommand(
        db, 'lead.opt_in', { lead_id: leadId, reason }, context(accountA, userActor),
      )).rejects.toMatchObject({ code: 'invalid_input' });
    }

    expect(await stateOf(db, leadId)).toBe('opted_out');
    expect(await eventsOf(db, 'temari.lead.opted_in.v1')).toEqual([]);
  });
});

describe('lead.opt_out_resolve actors', () => {
  it('refuses an assistant actor', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db, { assistantState: 'opted_out' });

    await expect(executeCommand(
      db, 'lead.opt_out_resolve', { lead_id: leadId }, context(accountA, assistantActor),
    )).rejects.toMatchObject({ code: 'forbidden' });

    expect(await eventsOf(db, 'temari.lead.opt_out_resolved.v1')).toEqual([]);
  });
});
