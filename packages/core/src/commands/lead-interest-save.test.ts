import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  accountA,
  accountB,
  assistantActor,
  context,
  freshDb,
  integrationActor,
  operatorActor,
  seedLead,
  systemActor,
  userActor,
} from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { leads, outbox, properties } from '../db/schema.ts';
import { newId } from '../ids.ts';
import { executeCommand } from '../pipeline.ts';
import { executeQuery } from '../queries/pipeline.ts';

async function seedProperty(db: Db, accountId = accountA, name = 'Casa Roble') {
  const propertyId = newId();
  await db.insert(properties).values({
    id: propertyId,
    accountId,
    kind: 'house',
    subtype: 'detached',
    name,
    active: true,
  });
  return propertyId;
}

function save(
  db: Db,
  leadId: string,
  propertyId: string,
  kind: 'interested' | 'offered',
  ctx = context(accountA, userActor),
) {
  return executeCommand(db, 'lead.interest_save', {
    lead_id: leadId, property_id: propertyId, kind,
  }, ctx);
}

async function getInterests(db: Db, leadId: string, accountId = accountA) {
  const lead = await executeQuery(db, 'lead.get', { lead_id: leadId }, context(accountId)) as {
    interests: Array<{
      property_id: string;
      name: string;
      interested_at: string | null;
      offered_at: string | null;
    }>;
  };
  return lead.interests;
}

describe('lead.interest_save', () => {
  it('sets interested_at for interested and keeps offered_at empty', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const propertyId = await seedProperty(db);

    await expect(save(db, leadId, propertyId, 'interested')).resolves.toEqual({
      lead_id: leadId, property_id: propertyId,
    });

    const interests = await getInterests(db, leadId);
    expect(interests).toHaveLength(1);
    expect(interests[0]).toMatchObject({
      property_id: propertyId, name: 'Casa Roble', offered_at: null,
    });
    expect(interests[0]!.interested_at).toEqual(expect.any(String));
    expect(await db.select().from(outbox)).toEqual([]);
  });

  it('sets offered_at for offered and keeps interested_at empty', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const propertyId = await seedProperty(db);

    await save(db, leadId, propertyId, 'offered');

    const interests = await getInterests(db, leadId);
    expect(interests).toHaveLength(1);
    expect(interests[0]).toMatchObject({
      property_id: propertyId, name: 'Casa Roble', interested_at: null,
    });
    expect(interests[0]!.offered_at).toEqual(expect.any(String));
  });

  it('keeps the other time when both kinds are saved and stays idempotent', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const propertyId = await seedProperty(db);

    await save(db, leadId, propertyId, 'interested');
    const interestedAt = (await getInterests(db, leadId))[0]!.interested_at;
    await save(db, leadId, propertyId, 'offered');
    await save(db, leadId, propertyId, 'offered');

    const interests = await getInterests(db, leadId);
    expect(interests).toHaveLength(1);
    expect(interests[0]!.interested_at).toBe(interestedAt);
    expect(interests[0]!.offered_at).toEqual(expect.any(String));
    expect(await db.select().from(outbox)).toEqual([]);
  });

  it('refuses a property of another account as property not found', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const foreignProperty = await seedProperty(db, accountB, 'Ajena');

    await expect(save(db, leadId, foreignProperty, 'interested')).rejects.toMatchObject({
      code: 'invalid_input',
      message: 'property not found',
    });
    expect(await getInterests(db, leadId)).toEqual([]);
  });

  it('refuses the assistant on opted-out, paused, trashed or discarded leads and allows handoff', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const propertyId = await seedProperty(db);

    await expect(save(db, leadId, propertyId, 'interested', context(accountA, assistantActor)))
      .resolves.toMatchObject({ lead_id: leadId });

    for (const assistantState of ['opted_out', 'paused']) {
      await db.update(leads).set({ assistantState }).where(eq(leads.id, leadId));
      await expect(save(db, leadId, propertyId, 'offered', context(accountA, assistantActor)))
        .rejects.toMatchObject({ code: 'forbidden' });
    }
    await db.update(leads).set({ assistantState: 'handoff' }).where(eq(leads.id, leadId));
    await expect(save(db, leadId, propertyId, 'offered', context(accountA, assistantActor)))
      .resolves.toMatchObject({ lead_id: leadId });

    for (const stage of ['trash', 'discarded']) {
      await db.update(leads).set({ stage }).where(eq(leads.id, leadId));
      await expect(save(db, leadId, propertyId, 'interested', context(accountA, assistantActor)))
        .rejects.toMatchObject({ code: 'invalid_input' });
    }
  });

  it('accepts api_key, operator and assistant actors but refuses other actors', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const propertyId = await seedProperty(db);

    for (const actor of [integrationActor, systemActor]) {
      await expect(save(db, leadId, propertyId, 'interested', context(accountA, actor)))
        .rejects.toMatchObject({ code: 'forbidden' });
    }
    await expect(save(db, leadId, propertyId, 'offered', context(accountA, operatorActor)))
      .resolves.toMatchObject({ property_id: propertyId });
    await expect(save(db, leadId, propertyId, 'interested', context(accountA, assistantActor)))
      .resolves.toMatchObject({ property_id: propertyId });
  });
});
