import { and, eq } from 'drizzle-orm';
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
import { leadContacts, leads, outbox } from '../db/schema.ts';
import { executeCommand } from '../pipeline.ts';

async function save(
  db: Db,
  leadId: string,
  input: { name?: string; email?: string },
  ctx = context(accountA, userActor),
) {
  return executeCommand(db, 'lead.contact_save', { lead_id: leadId, ...input }, ctx);
}

async function contactEvents(db: Db) {
  const rows = await db.select({ envelope: outbox.envelope }).from(outbox)
    .where(eq(outbox.type, 'temari.lead.contact_saved.v1'));
  return rows.map((row) => (row.envelope as { data: unknown }).data);
}

async function leadName(db: Db, leadId: string) {
  const [row] = await db.select({ name: leads.name }).from(leads).where(eq(leads.id, leadId));
  return row?.name;
}

describe('lead.contact_save', () => {
  it('fills a blank name and emits the changed value', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db, { ref_source: 'host', ref_id: 'ref-1' });

    await expect(save(db, leadId, { name: ' Ana ' })).resolves.toEqual({
      lead_id: leadId,
      name: 'saved',
    });

    expect(await leadName(db, leadId)).toBe('Ana');
    expect(await contactEvents(db)).toEqual([{
      lead_id: leadId,
      ref_source: 'host',
      ref_id: 'ref-1',
      name: 'Ana',
      email: null,
    }]);
  });

  it('keeps an existing name and writes no event when nothing changes', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await db.update(leads).set({ name: 'Ana' }).where(eq(leads.id, leadId));

    await expect(save(db, leadId, { name: 'Luz' })).resolves.toEqual({
      lead_id: leadId,
      name: 'kept',
    });

    expect(await leadName(db, leadId)).toBe('Ana');
    expect(await contactEvents(db)).toEqual([]);
  });

  it('adds a new email as primary when the lead has none', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db, { leadEmail: null });

    await expect(save(db, leadId, { email: ' Nueva@Example.com ' })).resolves.toEqual({
      lead_id: leadId,
      email: 'saved',
    });

    const contacts = await db.select().from(leadContacts)
      .where(and(eq(leadContacts.leadId, leadId), eq(leadContacts.kind, 'email')));
    expect(contacts).toHaveLength(1);
    expect(contacts[0]).toMatchObject({ value: 'nueva@example.com', isPrimary: true });
    expect(await contactEvents(db)).toEqual([{
      lead_id: leadId,
      ref_source: null,
      ref_id: null,
      name: null,
      email: 'nueva@example.com',
    }]);
  });

  it('adds a second email without making it primary', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    await expect(save(db, leadId, { email: 'otra@example.com' })).resolves.toEqual({
      lead_id: leadId,
      email: 'saved',
    });

    const contacts = (await db.select().from(leadContacts)
      .where(and(eq(leadContacts.leadId, leadId), eq(leadContacts.kind, 'email'))))
      .sort((a, b) => a.value.localeCompare(b.value));
    expect(contacts.map((contact) => ({
      value: contact.value,
      isPrimary: contact.isPrimary,
    }))).toEqual([
      { value: 'ana@example.com', isPrimary: true },
      { value: 'otra@example.com', isPrimary: false },
    ]);
  });

  it('repeats a saved name or email as unchanged with no event', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db, { leadEmail: null });

    await save(db, leadId, { name: 'Ana', email: 'ana@example.com' });
    expect(await contactEvents(db)).toHaveLength(1);
    await expect(save(db, leadId, { name: 'Ana', email: 'ANA@example.com' })).resolves.toEqual({
      lead_id: leadId,
      name: 'unchanged',
      email: 'unchanged',
    });
    expect(await contactEvents(db)).toHaveLength(1);
  });

  it('refuses an email held by another lead and writes nothing, name included', async () => {
    const db = await freshDb();
    const owner = await seedLead(db, { leadPhone: '+525512345601', leadEmail: 'tomado@example.com' });
    const other = await seedLead(db, { leadPhone: '+525512345602', leadEmail: null });

    await expect(save(db, other.leadId, {
      name: 'Luz', email: 'Tomado@example.com',
    })).rejects.toMatchObject({ code: 'invalid_input', message: 'contact_taken' });

    expect(await leadName(db, other.leadId)).toBeNull();
    const contacts = await db.select().from(leadContacts)
      .where(eq(leadContacts.leadId, other.leadId));
    expect(contacts.map((contact) => contact.kind)).toEqual(['phone']);
    expect(await db.select().from(leadContacts).where(and(
      eq(leadContacts.leadId, owner.leadId),
      eq(leadContacts.value, 'tomado@example.com'),
    ))).toHaveLength(1);
    expect(await contactEvents(db)).toEqual([]);
  });

  it('lets only one of two concurrent saves of one email win', async () => {
    const db = await freshDb();
    const first = await seedLead(db, { leadPhone: '+525512345611', leadEmail: null });
    const second = await seedLead(db, { leadPhone: '+525512345612', leadEmail: null });

    const outcomes = await Promise.allSettled([
      save(db, first.leadId, { email: 'carrera@example.com' }),
      save(db, second.leadId, { email: 'carrera@example.com' }),
    ]);
    const fulfilled = outcomes.filter((outcome) => outcome.status === 'fulfilled');
    const rejected = outcomes.filter(
      (outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected',
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toMatchObject({
      code: 'invalid_input',
      message: 'contact_taken',
    });
    expect(await db.select().from(leadContacts).where(eq(
      leadContacts.value, 'carrera@example.com',
    ))).toHaveLength(1);
  });

  it('does not find a lead from another account', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db, { accountId: accountB });

    await expect(save(db, leadId, { name: 'Ana' })).rejects.toMatchObject({
      code: 'invalid_input',
      message: 'lead not found',
    });
  });

  it('accepts api_key, operator and assistant actors but refuses other actors', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    for (const actor of [integrationActor, systemActor]) {
      await expect(save(db, leadId, { name: 'Ana' }, context(accountA, actor)))
        .rejects.toMatchObject({ code: 'forbidden' });
    }
    await expect(save(db, leadId, { name: 'Ana' }, context(accountA, operatorActor)))
      .resolves.toEqual({ lead_id: leadId, name: 'saved' });
    await expect(save(db, leadId, { email: 'assistant@example.com' }, context(accountA, assistantActor)))
      .resolves.toEqual({ lead_id: leadId, email: 'saved' });
  });

  it('refuses the assistant on opted-out, paused, trashed or discarded leads and allows handoff', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    await expect(save(db, leadId, { name: 'Ana' }, context(accountA, assistantActor)))
      .resolves.toEqual({ lead_id: leadId, name: 'saved' });

    for (const assistantState of ['opted_out', 'paused']) {
      await db.update(leads).set({ assistantState }).where(eq(leads.id, leadId));
      await expect(save(db, leadId, { email: 'otra@example.com' }, context(accountA, assistantActor)))
        .rejects.toMatchObject({ code: 'forbidden' });
    }
    await db.update(leads).set({ assistantState: 'handoff' }).where(eq(leads.id, leadId));
    await expect(save(db, leadId, { email: 'handoff@example.com' }, context(accountA, assistantActor)))
      .resolves.toEqual({ lead_id: leadId, email: 'saved' });

    for (const stage of ['trash', 'discarded']) {
      await db.update(leads).set({ stage }).where(eq(leads.id, leadId));
      await expect(save(db, leadId, {
        email: `${stage}@example.com`,
      }, context(accountA, assistantActor))).rejects.toMatchObject({ code: 'invalid_input' });
    }
  });

  it('allows the same email on a lead of another account', async () => {
    const db = await freshDb();
    await seedLead(db, { leadEmail: 'compartido@example.com' });
    const other = await seedLead(db, {
      accountId: accountB,
      leadPhone: '+525512345631',
      leadEmail: null,
    });

    await expect(save(db, other.leadId, { email: 'compartido@example.com' }, context(accountB)))
      .resolves.toEqual({ lead_id: other.leadId, email: 'saved' });
    expect(await contactEvents(db)).toEqual([{
      lead_id: other.leadId,
      ref_source: null,
      ref_id: null,
      name: null,
      email: 'compartido@example.com',
    }]);
  });

  it('emits only the changed field when the other field stays unchanged or kept', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db, { leadEmail: null });
    await save(db, leadId, { name: 'Ana' });

    await expect(save(db, leadId, { name: 'Luz', email: 'nueva@example.com' })).resolves.toEqual({
      lead_id: leadId,
      name: 'kept',
      email: 'saved',
    });
    expect(await contactEvents(db)).toEqual([
      {
        lead_id: leadId, ref_source: null, ref_id: null,
        name: 'Ana', email: null,
      },
      {
        lead_id: leadId, ref_source: null, ref_id: null,
        name: null, email: 'nueva@example.com',
      },
    ]);
  });

  it('resolves a merged lead id to the survivor', async () => {
    const db = await freshDb();
    const survivor = await seedLead(db, { leadPhone: '+525512345621', leadEmail: null });
    const merged = await seedLead(db, { leadPhone: '+525512345622', leadEmail: null });
    await executeCommand(db, 'lead.merge', {
      lead_id: survivor.leadId,
      merged_lead_id: merged.leadId,
    }, context(accountA, operatorActor));

    await expect(save(db, merged.leadId, { name: 'Ana' })).resolves.toEqual({
      lead_id: survivor.leadId,
      name: 'saved',
    });
    expect((await contactEvents(db))[0]).toMatchObject({ lead_id: survivor.leadId, name: 'Ana' });
  });

  describe('edit correction from the assistant', () => {
    const correctionCtx = (correction: { name?: string; email?: string }) => ({
      ...context(accountA, assistantActor),
      contactCorrection: correction,
    });

    it('replaces the stored name the edited text held', async () => {
      const db = await freshDb();
      const { leadId } = await seedLead(db);
      await db.update(leads).set({ name: 'Ana Lopez' }).where(eq(leads.id, leadId));

      await expect(save(db, leadId, { name: 'Ana Gómez' }, correctionCtx({ name: 'Ana Lopez' })))
        .resolves.toEqual({ lead_id: leadId, name: 'saved' });
      expect(await leadName(db, leadId)).toBe('Ana Gómez');

      // Without the correction the same save keeps the name: the correction is what replaces it.
      await db.update(leads).set({ name: 'Ana Lopez' }).where(eq(leads.id, leadId));
      await expect(save(db, leadId, { name: 'Ana Gómez' }, context(accountA, assistantActor)))
        .resolves.toEqual({ lead_id: leadId, name: 'kept' });
      expect(await leadName(db, leadId)).toBe('Ana Lopez');
    });

    it('keeps a name a person recorded when the correction names another value', async () => {
      const db = await freshDb();
      const { leadId } = await seedLead(db);
      await db.update(leads).set({ name: 'Luz' }).where(eq(leads.id, leadId));

      await expect(save(db, leadId, { name: 'Ana Gómez' }, correctionCtx({ name: 'Ana' })))
        .resolves.toEqual({ lead_id: leadId, name: 'kept' });
      expect(await leadName(db, leadId)).toBe('Luz');
      expect(await contactEvents(db)).toEqual([]);
    });

    it('replaces the corrected email row and keeps its primary flag', async () => {
      const db = await freshDb();
      const { leadId } = await seedLead(db);
      const [before] = await db.select().from(leadContacts)
        .where(and(eq(leadContacts.leadId, leadId), eq(leadContacts.kind, 'email')));

      await expect(save(db, leadId, { email: 'nueva@example.com' }, correctionCtx({ email: 'ana@example.com' })))
        .resolves.toEqual({ lead_id: leadId, email: 'saved' });

      const contacts = await db.select().from(leadContacts)
        .where(and(eq(leadContacts.leadId, leadId), eq(leadContacts.kind, 'email')));
      expect(contacts).toEqual([expect.objectContaining({
        id: before?.id,
        value: 'nueva@example.com',
        isPrimary: true,
      })]);
    });

    it('adds a second email without the correction (the old behaviour)', async () => {
      const db = await freshDb();
      const { leadId } = await seedLead(db);

      await save(db, leadId, { email: 'nueva@example.com' }, context(accountA, assistantActor));

      const contacts = await db.select().from(leadContacts)
        .where(and(eq(leadContacts.leadId, leadId), eq(leadContacts.kind, 'email')));
      expect(contacts.map((contact) => contact.value).sort())
        .toEqual(['ana@example.com', 'nueva@example.com']);
    });

    it('refuses a corrected email held by another lead and writes nothing, name included', async () => {
      const db = await freshDb();
      const { leadId } = await seedLead(db);
      await seedLead(db, { leadPhone: '+525500000001', leadEmail: 'taken@example.com' });
      await db.update(leads).set({ name: 'Ana Lopez' }).where(eq(leads.id, leadId));

      await expect(save(
        db,
        leadId,
        { name: 'Ana Gómez', email: 'taken@example.com' },
        correctionCtx({ name: 'Ana Lopez', email: 'ana@example.com' }),
      )).rejects.toMatchObject({ code: 'invalid_input', message: 'contact_taken' });

      expect(await leadName(db, leadId)).toBe('Ana Lopez');
      const contacts = await db.select().from(leadContacts)
        .where(and(eq(leadContacts.leadId, leadId), eq(leadContacts.kind, 'email')));
      expect(contacts.map((contact) => contact.value)).toEqual(['ana@example.com']);
    });

    it('ignores the correction for an actor that is not the assistant', async () => {
      const db = await freshDb();
      const { leadId } = await seedLead(db);
      await db.update(leads).set({ name: 'Ana Lopez' }).where(eq(leads.id, leadId));

      await expect(save(db, leadId, { name: 'Ana Gómez' }, {
        ...context(accountA, userActor),
        contactCorrection: { name: 'Ana Lopez' },
      })).resolves.toEqual({ lead_id: leadId, name: 'kept' });
      expect(await leadName(db, leadId)).toBe('Ana Lopez');
    });
  });
});
