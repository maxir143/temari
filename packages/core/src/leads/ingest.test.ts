import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { leadIngestHandler } from '../commands/lead-ingest.ts';
import type { Db } from '../db/client.ts';
import { accounts, leadContacts, leadInquiries, leads } from '../db/schema.ts';
import { withAccount } from '../db/scope.ts';
import { executeQuery } from '../queries/pipeline.ts';
import { executeCommand, type CommandContext, type EmittedEvent } from '../pipeline.ts';
import { createTestDb } from '../testing.ts';

const accountA = '018f0000-0000-7000-8000-00000000000a';
const accountB = '018f0000-0000-7000-8000-00000000000b';

type IngestResult = {
  output: { lead_id: string; created: boolean };
  events: EmittedEvent[];
};

function context(accountId: string): CommandContext {
  return {
    accountId,
    actor: { type: 'api_key', id: 'test_key' },
    correlationId: 'test_correlation',
    scopes: ['leads:write', 'leads:read'],
  };
}

function ingest(db: Db, accountId: string, input: unknown): Promise<IngestResult> {
  return withAccount(db, accountId, (tx) => leadIngestHandler(tx, input, context(accountId))) as Promise<IngestResult>;
}

describe('lead.ingest', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
    for (const id of [accountA, accountB]) {
      await db.insert(accounts).values({
        id,
        email: `${id}@example.test`,
        name: 'Test broker',
        country: 'MX',
        timezone: 'America/Mexico_City',
      });
    }
  });

  it('creates a lead with two contacts, one inquiry and one ingested event', async () => {
    const result = await ingest(db, accountA, {
      name: 'Ana',
      contacts: [
        { kind: 'phone', value: '55 1234 5678', label: 'mobile' },
        { kind: 'email', value: ' Ana@Example.COM ' },
      ],
      source: 'api',
      ref_source: 'host-app',
      ref_id: 'ref-1',
      consent: { marketing: true },
      metadata: { channel: 'web' },
    });

    expect(result.output).toEqual({ lead_id: expect.any(String), created: true });
    const leadId = result.output.lead_id;
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({
      type: 'temari.lead.ingested.v1',
      accountId: accountA,
      subject: `lead/${leadId}`,
      data: { lead_id: leadId, source: 'api', ref_source: 'host-app', ref_id: 'ref-1' },
    });
    expect(result.events[0]?.data).not.toHaveProperty('metadata');

    const [lead] = await db.select().from(leads);
    expect(lead).toMatchObject({
      id: leadId,
      name: 'Ana',
      stage: 'new',
      assistantState: 'active',
      refSource: 'host-app',
      refId: 'ref-1',
      metadata: { channel: 'web' },
    });
    expect(lead?.consent).toEqual({ marketing: true });

    const contacts = await db.select().from(leadContacts);
    expect(contacts).toHaveLength(2);
    expect(contacts.map((contact) => [contact.kind, contact.value, contact.isPrimary])).toEqual([
      ['phone', '+525512345678', true],
      ['email', 'ana@example.com', true],
    ]);
    expect(contacts[0]?.label).toBe('mobile');

    const inquiries = await db.select().from(leadInquiries);
    expect(inquiries).toHaveLength(1);
    expect(inquiries[0]).toMatchObject({
      leadId,
      source: 'api',
      refSource: 'host-app',
      refId: 'ref-1',
      metadata: { channel: 'web' },
    });
    expect(inquiries[0]?.conflictLeadIds).toEqual([]);
  });

  it('keeps the first ref under first policy and takes the latest under latest', async () => {
    const first = await ingest(db, accountA, {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
      ref_source: 'host-a',
      ref_id: 'one',
    });
    const second = await ingest(db, accountA, {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
      ref_source: 'host-b',
      ref_id: 'two',
    });

    expect(second.output).toEqual({ lead_id: first.output.lead_id, created: false });
    expect(second.events[0]?.data).toMatchObject({ ref_source: 'host-a', ref_id: 'one' });
    expect(await db.select().from(leads)).toHaveLength(1);
    const firstPolicy = await db.select().from(leads);
    expect(firstPolicy[0]).toMatchObject({ refSource: 'host-a', refId: 'one' });
    expect(await db.select().from(leads)).toHaveLength(1);
    const refs = await executeQuery(db, 'lead.get', {
      lead_id: first.output.lead_id,
    }, context(accountA)) as { external_refs: unknown[] };
    expect(refs.external_refs).toEqual([
      { ref_source: 'host-a', ref_id: 'one', created_at: expect.any(String) },
      { ref_source: 'host-b', ref_id: 'two', created_at: expect.any(String) },
    ]);

    await db.update(accounts).set({ leadRefPolicy: 'latest' }).where(eq(accounts.id, accountA));
    const third = await ingest(db, accountA, {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
      ref_source: 'host-c',
      ref_id: 'three',
    });
    expect(third.events[0]?.data).toMatchObject({ ref_source: 'host-c', ref_id: 'three' });
    const [latest] = await db.select().from(leads);
    expect(latest).toMatchObject({ refSource: 'host-c', refId: 'three' });
    const allRefs = await executeQuery(db, 'lead.get', {
      lead_id: first.output.lead_id,
    }, context(accountA)) as { external_refs: unknown[] };
    expect(allRefs.external_refs).toHaveLength(3);
  });

  it('merges lead metadata on re-ingest and deletes keys sent as null', async () => {
    const first = await ingest(db, accountA, {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
      metadata: { k: 'value', keep: 1 },
    });
    await ingest(db, accountA, {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
      metadata: { k: null, added: true },
    });

    const [lead] = await db.select().from(leads).where(eq(leads.id, first.output.lead_id));
    expect(lead?.metadata).toEqual({ keep: 1, added: true });
  });

  it('reinquires the same lead when the phone matches and the email is new', async () => {
    const first = await ingest(db, accountA, {
      contacts: [
        { kind: 'phone', value: '+52 55 1234 5678' },
        { kind: 'email', value: 'ana@example.com' },
      ],
      source: 'api',
    });

    const second = await ingest(db, accountA, {
      contacts: [
        { kind: 'phone', value: '55 1234 5678' },
        { kind: 'email', value: 'other@example.com' },
      ],
      source: 'csv',
      ref_source: 'csv',
      ref_id: 'ref-2',
    });

    expect(second.output).toEqual({ lead_id: first.output.lead_id, created: false });
    expect(second.events).toHaveLength(1);
    expect(second.events[0]).toMatchObject({
      type: 'temari.lead.reinquired.v1',
      accountId: accountA,
      subject: `lead/${first.output.lead_id}`,
      data: {
        lead_id: first.output.lead_id,
        inquiry_id: expect.any(String),
        source: 'csv',
        ref_source: 'csv',
        ref_id: 'ref-2',
        conflict_lead_ids: [],
      },
    });
    expect(await db.select().from(leadContacts)).toHaveLength(2);
    expect(await db.select().from(leadInquiries)).toHaveLength(2);
  });

  it('uses the phone match as the target and records the email conflict', async () => {
    const leadA = await ingest(db, accountA, {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
    });
    const leadB = await ingest(db, accountA, {
      contacts: [{ kind: 'email', value: 'ana@example.com' }],
      source: 'api',
    });

    const result = await ingest(db, accountA, {
      contacts: [
        { kind: 'email', value: 'ANA@example.com' },
        { kind: 'phone', value: '+52 55 1234 5678' },
      ],
      source: 'api',
    });

    expect(result.output).toEqual({ lead_id: leadA.output.lead_id, created: false });
    expect(result.events[0]).toMatchObject({
      type: 'temari.lead.reinquired.v1',
      data: { conflict_lead_ids: [leadB.output.lead_id] },
    });
    expect(await db.select().from(leadContacts)).toHaveLength(2);
    const inquiries = await db.select().from(leadInquiries);
    expect(inquiries).toHaveLength(3);
    expect(inquiries[2]?.conflictLeadIds).toEqual([leadB.output.lead_id]);
  });

  it('ingests the same external ref once and returns the same lead on repeat', async () => {
    const first = await executeCommand(db, 'lead.ingest', {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
      ref_source: 'host-app',
      ref_id: 'ext-1',
    }, context(accountA)) as { lead_id: string; created: boolean };

    const second = await executeCommand(db, 'lead.ingest', {
      contacts: [{ kind: 'email', value: 'otra@example.com' }],
      source: 'api',
      ref_source: 'host-app',
      ref_id: 'ext-1',
    }, context(accountA)) as { lead_id: string; created: boolean };

    expect(first.created).toBe(true);
    expect(second).toEqual({ lead_id: first.lead_id, created: false });
    const found = await executeQuery(db, 'lead.get', {
      ref_source: 'host-app',
      ref_id: 'ext-1',
    }, context(accountA)) as { id: string; external_refs: unknown[] };
    expect(found.id).toBe(first.lead_id);
    expect(found.external_refs).toEqual([
      { ref_source: 'host-app', ref_id: 'ext-1', created_at: expect.any(String) },
    ]);
  });

  it('lets an existing external ref win over a contact match on another lead', async () => {
    const leadA = await executeCommand(db, 'lead.ingest', {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
      ref_source: 'host-app',
      ref_id: 'ext-a',
    }, context(accountA)) as { lead_id: string; created: boolean };
    const leadB = await executeCommand(db, 'lead.ingest', {
      contacts: [{ kind: 'phone', value: '55 2222 3333' }],
      source: 'api',
    }, context(accountA)) as { lead_id: string; created: boolean };

    const result = await executeCommand(db, 'lead.ingest', {
      contacts: [{ kind: 'phone', value: '55 2222 3333' }],
      source: 'api',
      ref_source: 'host-app',
      ref_id: 'ext-a',
    }, context(accountA)) as { lead_id: string; created: boolean };

    expect(result).toEqual({ lead_id: leadA.lead_id, created: false });
    expect(result.lead_id).not.toBe(leadB.lead_id);
  });

  it('attaches a new external ref when contacts match an existing lead', async () => {
    const first = await executeCommand(db, 'lead.ingest', {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
    }, context(accountA)) as { lead_id: string; created: boolean };

    const second = await executeCommand(db, 'lead.ingest', {
      contacts: [{ kind: 'phone', value: '+52 55 1234 5678' }],
      source: 'api',
      ref_source: 'host-app',
      ref_id: 'ext-new',
    }, context(accountA)) as { lead_id: string; created: boolean };

    expect(second).toEqual({ lead_id: first.lead_id, created: false });
    const found = await executeQuery(db, 'lead.get', {
      ref_source: 'host-app',
      ref_id: 'ext-new',
    }, context(accountA)) as { id: string; external_refs: unknown[] };
    expect(found.id).toBe(first.lead_id);
    expect(found.external_refs).toEqual([
      { ref_source: 'host-app', ref_id: 'ext-new', created_at: expect.any(String) },
    ]);
  });

  it('stores reply_until on ingest and leaves it null when absent', async () => {
    const at = '2026-01-10T18:30:00-06:00';
    const withWindow = await executeCommand(db, 'lead.ingest', {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
      reply_until: at,
    }, context(accountA)) as { lead_id: string; created: boolean };
    const withoutWindow = await executeCommand(db, 'lead.ingest', {
      contacts: [{ kind: 'phone', value: '55 2222 3333' }],
      source: 'api',
    }, context(accountA)) as { lead_id: string; created: boolean };

    const rows = await db.select({ id: leads.id, replyUntil: leads.replyUntil }).from(leads);
    expect(rows.find((row) => row.id === withWindow.lead_id)?.replyUntil).toEqual(new Date(at));
    expect(rows.find((row) => row.id === withoutWindow.lead_id)?.replyUntil).toBeNull();
  });

  it('overwrites reply_until on reinquiry and keeps it when the reinquiry omits it', async () => {
    const first = '2026-01-10T18:30:00-06:00';
    const second = '2026-01-11T09:00:00-06:00';
    const lead = await executeCommand(db, 'lead.ingest', {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
      reply_until: first,
    }, context(accountA)) as { lead_id: string; created: boolean };

    await executeCommand(db, 'lead.ingest', {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
      reply_until: second,
    }, context(accountA));
    const changed = await db.select({ replyUntil: leads.replyUntil }).from(leads)
      .where(eq(leads.id, lead.lead_id));
    expect(changed[0]?.replyUntil).toEqual(new Date(second));

    await executeCommand(db, 'lead.ingest', {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
    }, context(accountA));
    const kept = await db.select({ replyUntil: leads.replyUntil }).from(leads)
      .where(eq(leads.id, lead.lead_id));
    expect(kept[0]?.replyUntil).toEqual(new Date(second));
  });

  it('rejects an invalid reply_until', async () => {
    await expect(executeCommand(db, 'lead.ingest', {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
      reply_until: 'mañana',
    }, context(accountA))).rejects.toMatchObject({ code: 'invalid_input' });
    expect(await db.select().from(leads)).toEqual([]);
  });

  it('stores host context on ingest and leaves it null when absent', async () => {
    const withContext = await executeCommand(db, 'lead.ingest', {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
      context: '  Depto Reforma, 2 recámaras, 3.2 MDP  ',
    }, context(accountA)) as { lead_id: string; created: boolean };
    const withoutContext = await executeCommand(db, 'lead.ingest', {
      contacts: [{ kind: 'phone', value: '55 2222 3333' }],
      source: 'api',
    }, context(accountA)) as { lead_id: string; created: boolean };

    const rows = await db.select({ id: leads.id, context: leads.context }).from(leads);
    expect(rows.find((row) => row.id === withContext.lead_id)?.context)
      .toBe('Depto Reforma, 2 recámaras, 3.2 MDP');
    expect(rows.find((row) => row.id === withoutContext.lead_id)?.context).toBeNull();
  });

  it('replaces context on reinquiry, keeps it when omitted and never puts it in public events', async () => {
    const first = await executeCommand(db, 'lead.ingest', {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
      context: 'Depto A, 3 MDP',
    }, context(accountA)) as { lead_id: string; created: boolean };

    const replaced = await ingest(db, accountA, {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
      context: 'Depto B, 4 MDP',
    });
    expect(replaced.events[0]).toMatchObject({ type: 'temari.lead.reinquired.v1' });
    expect(replaced.events[0]!.data).not.toHaveProperty('context');
    const changed = await db.select({ context: leads.context }).from(leads)
      .where(eq(leads.id, first.lead_id));
    expect(changed[0]?.context).toBe('Depto B, 4 MDP');

    const kept = await ingest(db, accountA, {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
    });
    expect(kept.events[0]!.data).not.toHaveProperty('context');
    const unchanged = await db.select({ context: leads.context }).from(leads)
      .where(eq(leads.id, first.lead_id));
    expect(unchanged[0]?.context).toBe('Depto B, 4 MDP');
  });

  it('carries an optional first_contact override on the ingested event', async () => {
    const forced = await ingest(db, accountA, {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
      first_contact: true,
    });
    expect(forced.events[0]?.data).toMatchObject({ first_contact: true });

    const blocked = await ingest(db, accountA, {
      contacts: [{ kind: 'phone', value: '55 2222 3333' }],
      source: 'api',
      first_contact: false,
    });
    expect(blocked.events[0]?.data).toMatchObject({ first_contact: false });
  });
});
