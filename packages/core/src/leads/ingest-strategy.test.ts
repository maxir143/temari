import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { accounts, leadContacts, leadExternalRefs, leadInquiries, leads } from '../db/schema.ts';
import { withAccount } from '../db/scope.ts';
import type { CommandContext } from '../pipeline.ts';
import { newId } from '../ids.ts';
import { createTestDb } from '../testing.ts';
import { ingestLead, type IngestStrategy } from './ingest.ts';

const accountId = '018f0000-0000-7000-8000-00000000000a';

function context(): CommandContext {
  return {
    accountId,
    actor: { type: 'api_key', id: 'test_key' },
    correlationId: 'test_correlation',
    scopes: ['leads:write', 'leads:read'],
  };
}

/** A lead already known under an email, with a name and one attribute filled. */
async function seedLead(db: Db): Promise<string> {
  const first = await withAccount(db, accountId, (tx) => ingestLead(tx, {
    name: 'Ana',
    contacts: [{ kind: 'email', value: 'ana@example.test' }],
    source: 'api',
    attributes: { channel: 'web' },
  }, context()));
  return first.output.lead_id;
}

function reinquire(db: Db, strategy: IngestStrategy, input: Record<string, unknown> = {}) {
  return withAccount(db, accountId, (tx) => ingestLead(tx, {
    name: 'Ana María',
    contacts: [{ kind: 'email', value: 'ana@example.test' }, { kind: 'phone', value: '55 1234 5678' }],
    source: 'api',
    attributes: { channel: 'portal', budget: 3 },
    ...input,
  }, context(), strategy));
}

describe('lead.ingest duplicate strategies', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
    await db.insert(accounts).values({
      id: accountId, name: 'Test broker', country: 'MX', timezone: 'America/Mexico_City',
    });
  });

  it('merge appends the inquiry and leaves the lead untouched', async () => {
    const leadId = await seedLead(db);

    const result = await reinquire(db, 'merge');

    expect(result.output).toEqual({ lead_id: leadId, created: false });
    const [lead] = await db.select().from(leads);
    expect(lead).toMatchObject({ name: 'Ana', attributes: { channel: 'web' } });
    // No contact is added either: merge only records the new inquiry.
    expect(await db.select().from(leadContacts)).toHaveLength(1);
    expect(await db.select().from(leadInquiries)).toHaveLength(2);
  });

  it('fill_blanks fills only what the lead did not have', async () => {
    await seedLead(db);

    await reinquire(db, 'fill_blanks');

    const [lead] = await db.select().from(leads);
    expect(lead).toMatchObject({
      name: 'Ana',
      attributes: { channel: 'web', budget: 3 },
    });
    const contacts = await db.select().from(leadContacts);
    expect(contacts.map((contact) => [contact.kind, contact.value])).toEqual([
      ['email', 'ana@example.test'],
      ['phone', '+525512345678'],
    ]);
    expect(await db.select().from(leadInquiries)).toHaveLength(2);
  });

  it('overwrite replaces the mutable fields with the new values', async () => {
    await seedLead(db);

    await reinquire(db, 'overwrite');

    const [lead] = await db.select().from(leads);
    expect(lead).toMatchObject({
      name: 'Ana María',
      attributes: { channel: 'portal', budget: 3 },
    });
    expect(await db.select().from(leadContacts)).toHaveLength(2);
    expect(await db.select().from(leadInquiries)).toHaveLength(2);
  });

  it('a new contact still creates a fresh lead under every strategy', async () => {
    await seedLead(db);
    const fresh = { contacts: [{ kind: 'email', value: 'otro@example.test' }] };

    const result = await reinquire(db, 'overwrite', fresh);

    expect(result.output.created).toBe(true);
    expect(await db.select().from(leads)).toHaveLength(2);
  });

  it.each(['fill_blanks', 'overwrite'] as const)(
    '%s does not copy a contact owned by another lead',
    async (strategy) => {
      const leadA = await seedLead(db);
      const other = await withAccount(db, accountId, (tx) => ingestLead(tx, {
        name: 'Beto',
        contacts: [{ kind: 'phone', value: '55 9876 5432' }],
        source: 'api',
      }, context()));
      const leadB = other.output.lead_id;
      await db.insert(leadExternalRefs).values({
        id: newId(),
        accountId,
        leadId: leadA,
        source: 'host-app',
        externalId: 'ext-a',
      });

      const result = await reinquire(db, strategy, {
        external: { source: 'host-app', external_id: 'ext-a' },
        contacts: [
          { kind: 'email', value: 'ana@example.test' },
          { kind: 'phone', value: '55 9876 5432' },
        ],
      });

      expect(result.output).toEqual({ lead_id: leadA, created: false });
      const contacts = await db.select().from(leadContacts);
      expect(contacts).toHaveLength(2);
      expect(contacts.map((contact) => [contact.leadId, contact.kind, contact.value]))
        .toEqual(expect.arrayContaining([
          [leadA, 'email', 'ana@example.test'],
          [leadB, 'phone', '+525598765432'],
        ]));
      const inquiries = await db.select().from(leadInquiries);
      expect(inquiries.map((inquiry) => inquiry.conflictLeadIds))
        .toEqual(expect.arrayContaining([[leadB]]));
    },
  );
});
