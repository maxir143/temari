import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  accountA,
  accountB,
  assistantActor,
  context,
  freshDb,
  operatorActor,
  seedLead,
  userActor,
} from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { leads, outbox, properties } from '../db/schema.ts';
import { newId } from '../ids.ts';
import { executeCommand } from '../pipeline.ts';
import { executeQuery } from '../queries/pipeline.ts';

async function seedProperty(
  db: Db,
  accountId = accountA,
  name = 'Casa Roble',
  active = true,
) {
  const propertyId = newId();
  await db.insert(properties).values({
    id: propertyId,
    accountId,
    kind: 'house',
    subtype: 'detached',
    name,
    active,
  });
  return propertyId;
}

type LogListOutput = {
  items: Array<{
    log_id: string;
    category: string;
    occurred_at: string;
    properties: Array<{ property_id: string; name: string; active: boolean }>;
    summary: string | null;
    metadata: Record<string, unknown>;
  }>;
};

function listLogs(
  db: Db,
  leadId: string,
  input: Record<string, unknown> = {},
  accountId = accountA,
) {
  return executeQuery(
    db,
    'lead.log_list',
    { lead_id: leadId, ...input },
    context(accountId, userActor),
  ) as Promise<LogListOutput>;
}

function log(
  db: Db,
  input: Record<string, unknown>,
  ctx = context(accountA, userActor),
) {
  return executeCommand(db, 'lead.log', input, ctx) as Promise<{
    log_id: string;
    created: boolean;
  }>;
}

describe('lead.log', () => {
  it('stores an entry and lists it newest first with its properties', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const firstProperty = await seedProperty(db, accountA, 'Casa Roble');
    const secondProperty = await seedProperty(db, accountA, 'Villa Sol', false);
    const now = Date.now();
    const older = new Date(now - 3 * 3600_000).toISOString();
    const newer = new Date(now - 3600_000).toISOString();

    const first = await log(db, {
      lead_id: leadId,
      category: 'home_viewed',
      occurred_at: older,
      property_ids: [firstProperty, secondProperty],
      summary: 'Vio dos casas en el portal.',
      metadata: { source: 'portal' },
      ref_source: 'portal',
      ref_id: 'view-1',
    });
    const second = await log(db, {
      lead_id: leadId,
      category: 'email_opened',
      occurred_at: newer,
      summary: 'Abrió el correo con la ficha.',
    });

    expect(first.created).toBe(true);
    expect(second.created).toBe(true);
    const result = await listLogs(db, leadId);
    expect(result.items).toEqual([
      {
        log_id: second.log_id,
        category: 'email_opened',
        occurred_at: newer,
        properties: [],
        summary: 'Abrió el correo con la ficha.',
        metadata: {},
      },
      {
        log_id: first.log_id,
        category: 'home_viewed',
        occurred_at: older,
        properties: [
          { property_id: firstProperty, name: 'Casa Roble', place: null, active: true },
          { property_id: secondProperty, name: 'Villa Sol', place: null, active: false },
        ],
        summary: 'Vio dos casas en el portal.',
        metadata: { source: 'portal' },
      },
    ]);
    expect(await db.select().from(outbox)).toEqual([]);
  });

  it('filters the list by category and applies the default limit', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const now = Date.now();
    for (let index = 0; index < 22; index += 1) {
      await log(db, {
        lead_id: leadId,
        category: index % 2 === 0 ? 'search' : 'email_sent',
        occurred_at: new Date(now - (22 - index) * 60_000).toISOString(),
        summary: `Entrada ${index}`,
      });
    }

    const all = await listLogs(db, leadId);
    expect(all.items).toHaveLength(20);
    expect(all.items[0]?.summary).toBe('Entrada 21');

    const searches = await listLogs(db, leadId, { category: 'search', limit: 50 });
    expect(searches.items).toHaveLength(11);
    expect(searches.items.every((item) => item.category === 'search')).toBe(true);

    await expect(listLogs(db, leadId, { limit: 51 })).rejects.toMatchObject({
      code: 'invalid_input',
    });
  });

  it('replays a repeated ref with created false and changes nothing', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const occurredAt = new Date(Date.now() - 60_000).toISOString();
    const input = {
      lead_id: leadId,
      category: 'email_clicked',
      occurred_at: occurredAt,
      summary: 'Hizo clic en la ficha.',
      ref_source: 'mailcampaign',
      ref_id: 'click-7',
    };

    const first = await log(db, input);
    const second = await log(db, { ...input, summary: 'Otro texto' });

    expect(first.created).toBe(true);
    expect(second).toEqual({ log_id: first.log_id, created: false });
    const result = await listLogs(db, leadId);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.summary).toBe('Hizo clic en la ficha.');
    expect(await db.select().from(outbox)).toEqual([]);
  });

  it('refuses a property from another account or unknown property', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const foreignProperty = await seedProperty(db, accountB, 'Ajena');

    for (const propertyId of [foreignProperty, newId()]) {
      await expect(log(db, {
        lead_id: leadId,
        category: 'home_viewed',
        occurred_at: new Date(Date.now() - 60_000).toISOString(),
        property_ids: [propertyId],
      })).rejects.toMatchObject({ code: 'invalid_input', message: 'property not found' });
    }
    expect((await listLogs(db, leadId)).items).toEqual([]);
    expect(await db.select().from(outbox)).toEqual([]);
  });

  it('refuses assistant, future times and invalid entries but allows any lead stage and state', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const base = {
      lead_id: leadId,
      category: 'search',
      occurred_at: new Date(Date.now() - 60_000).toISOString(),
      summary: 'Buscó casas.',
    };

    await expect(log(db, base, context(accountA, assistantActor)))
      .rejects.toMatchObject({ code: 'forbidden' });
    await expect(log(db, {
      ...base,
      occurred_at: new Date(Date.now() + 6 * 60_000).toISOString(),
    })).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(log(db, { ...base, summary: undefined }))
      .rejects.toMatchObject({ code: 'invalid_input' });
    await expect(log(db, {
      ...base,
      property_ids: Array.from({ length: 21 }, () => newId()),
    })).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(log(db, { ...base, property_ids: [newId(), newId()] }))
      .rejects.toMatchObject({ code: 'invalid_input', message: 'property not found' });

    for (const stage of ['new', 'contacted', 'appointment', 'trash', 'discarded']) {
      for (const assistantState of ['active', 'paused', 'handoff', 'opted_out']) {
        await db.update(leads).set({ stage, assistantState }).where(eq(leads.id, leadId));
        await expect(log(db, base)).resolves.toMatchObject({ created: true });
      }
    }

    await db.update(leads).set({ stage: 'trash', assistantState: 'opted_out' })
      .where(eq(leads.id, leadId));
    await expect(log(db, base, context(accountA, operatorActor)))
      .resolves.toMatchObject({ created: true });
    expect(await db.select().from(outbox)).toEqual([]);
  });

  it('never changes the lead and stores nothing for another account', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await db.update(leads).set({ stage: 'appointment', assistantState: 'handoff' })
      .where(eq(leads.id, leadId));
    const [before] = await db.select().from(leads).where(eq(leads.id, leadId));

    await log(db, {
      lead_id: leadId,
      category: 'deal_won',
      occurred_at: new Date(Date.now() - 60_000).toISOString(),
      summary: 'Cerró la compra de la casa.',
    });

    const [after] = await db.select().from(leads).where(eq(leads.id, leadId));
    expect(after).toEqual(before);
    await expect(listLogs(db, leadId, {}, accountB))
      .rejects.toMatchObject({ code: 'not_found', message: 'lead not found' });
    await expect(executeQuery(db, 'lead.log_list', {
      lead_id: newId(),
    }, context(accountA, userActor))).rejects.toMatchObject({
      code: 'not_found',
      message: 'lead not found',
    });
  });

  it('moves entries to the survivor on lead.merge and resolves the old id', async () => {
    const db = await freshDb();
    const survivor = await seedLead(db, {
      leadPhone: '+525512345691',
      leadEmail: 'survivor-log@example.com',
    });
    const merged = await seedLead(db, {
      leadPhone: '+525512345692',
      leadEmail: 'merged-log@example.com',
    });
    const propertyId = await seedProperty(db);
    const occurredAt = new Date(Date.now() - 60_000).toISOString();
    const logged = await log(db, {
      lead_id: merged.leadId,
      category: 'home_viewed',
      occurred_at: occurredAt,
      property_ids: [propertyId],
      summary: 'Vio la casa antes de la fusión.',
    });

    await executeCommand(db, 'lead.merge', {
      lead_id: survivor.leadId,
      merged_lead_id: merged.leadId,
    }, context(accountA, userActor));

    const onSurvivor = await listLogs(db, survivor.leadId);
    expect(onSurvivor.items).toEqual([{
      log_id: logged.log_id,
      category: 'home_viewed',
      occurred_at: occurredAt,
      properties: [{ property_id: propertyId, name: 'Casa Roble', place: null, active: true }],
      summary: 'Vio la casa antes de la fusión.',
      metadata: {},
    }]);
    expect((await listLogs(db, merged.leadId)).items).toEqual(onSurvivor.items);
  });
});
