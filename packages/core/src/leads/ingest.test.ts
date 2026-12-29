import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { leadIngestHandler } from '../commands/lead-ingest.ts';
import type { Db } from '../db/client.ts';
import { accounts, conversations, leadContacts, leadInquiries, leads } from '../db/schema.ts';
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

function settingsContext(accountId: string): CommandContext {
  return {
    accountId,
    actor: { type: 'api_key', id: 'test_key' },
    correlationId: 'test_settings',
    scopes: ['connections:write'],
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

  it('stores agent_name on ingest and a reinquiry without it keeps it', async () => {
    const first = await executeCommand(db, 'lead.ingest', {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
      agent_name: 'Sofía',
    }, context(accountA)) as { lead_id: string };
    const got = await executeQuery(db, 'lead.get', {
      lead_id: first.lead_id,
    }, context(accountA)) as { agent_name: string | null };
    expect(got.agent_name).toBe('Sofía');

    await executeCommand(db, 'lead.ingest', {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
    }, context(accountA));
    const [stored] = await db.select().from(leads).where(eq(leads.id, first.lead_id));
    expect(stored?.agentName).toBe('Sofía');
    const kept = await executeQuery(db, 'lead.get', {
      lead_id: first.lead_id,
    }, context(accountA)) as { agent_name: string | null };
    expect(kept.agent_name).toBe('Sofía');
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

  it('new lead with a playbook pins its session from that playbook', async () => {
    const visit = await executeCommand(db, 'assistant_config.create', {
      playbook: 'property_visit',
    }, settingsContext(accountA)) as { config_id: string };
    await executeCommand(db, 'assistant_config.create', {}, settingsContext(accountA));

    const lead = await ingest(db, accountA, {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
      playbook: 'property_visit',
    });
    await executeCommand(db, 'message.receive', {
      lead_id: lead.output.lead_id,
      body: 'hola',
    }, context(accountA));

    const [session] = await db.select().from(conversations)
      .where(eq(conversations.leadId, lead.output.lead_id));
    expect(session?.assistantConfigId).toBe(visit.config_id);
    const got = await executeQuery(db, 'lead.get', {
      lead_id: lead.output.lead_id,
    }, context(accountA)) as { playbook: string };
    expect(got.playbook).toBe('property_visit');
  });

  it('rejects an unknown playbook or one with no active version', async () => {
    await expect(ingest(db, accountA, {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
      playbook: 'property_visit',
    })).rejects.toMatchObject({ code: 'invalid_input', message: 'playbook not found' });

    await expect(executeCommand(db, 'lead.ingest', {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
      playbook: 'Not a slug',
    }, context(accountA))).rejects.toMatchObject({ code: 'invalid_input' });
    expect(await db.select().from(leads)).toEqual([]);

    // default is always accepted, even with no active version.
    const plain = await ingest(db, accountA, {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
      playbook: 'default',
    });
    expect(plain.output.created).toBe(true);
  });

  it('re-ingest with another playbook repins the existing session without cutover', async () => {
    await executeCommand(db, 'assistant_config.create', {}, settingsContext(accountA));
    const visit = await executeCommand(db, 'assistant_config.create', {
      playbook: 'property_visit',
    }, settingsContext(accountA)) as { config_id: string };
    const lead = await executeCommand(db, 'lead.ingest', {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
    }, context(accountA)) as { lead_id: string };
    await executeCommand(db, 'message.receive', {
      lead_id: lead.lead_id,
      body: 'hola',
    }, context(accountA));
    const cutover = new Date('2026-01-01T00:00:00.000Z');
    await db.update(conversations).set({ contextFrom: cutover })
      .where(eq(conversations.leadId, lead.lead_id));

    await executeCommand(db, 'lead.ingest', {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
      playbook: 'property_visit',
    }, context(accountA));

    const [stored] = await db.select().from(leads).where(eq(leads.id, lead.lead_id));
    expect(stored?.playbook).toBe('property_visit');
    const [session] = await db.select().from(conversations)
      .where(eq(conversations.leadId, lead.lead_id));
    expect(session?.assistantConfigId).toBe(visit.config_id);
    expect(session?.contextFrom).toEqual(cutover);
    const got = await executeQuery(db, 'lead.get', {
      lead_id: lead.lead_id,
    }, context(accountA)) as { playbook: string };
    expect(got.playbook).toBe('property_visit');
  });

  it('re-ingest absent or with the same playbook keeps the pin', async () => {
    const p1 = await executeCommand(db, 'assistant_config.create', {
      playbook: 'property_visit',
    }, settingsContext(accountA)) as { config_id: string };
    await executeCommand(db, 'assistant_config.create', {
      playbook: 'property_visit',
      activation: 'add',
    }, settingsContext(accountA));
    const lead = await executeCommand(db, 'lead.ingest', {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
      playbook: 'property_visit',
    }, context(accountA)) as { lead_id: string };
    await executeCommand(db, 'message.receive', {
      lead_id: lead.lead_id,
      body: 'hola',
    }, context(accountA));
    const [initial] = await db.select().from(conversations)
      .where(eq(conversations.leadId, lead.lead_id));
    expect(initial?.assistantConfigId).toBe(p1.config_id);

    await executeCommand(db, 'lead.ingest', {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
    }, context(accountA));
    await executeCommand(db, 'lead.ingest', {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
      playbook: 'property_visit',
    }, context(accountA));

    const [stored] = await db.select().from(leads).where(eq(leads.id, lead.lead_id));
    expect(stored?.playbook).toBe('property_visit');
    const [session] = await db.select().from(conversations)
      .where(eq(conversations.leadId, lead.lead_id));
    expect(session?.assistantConfigId).toBe(p1.config_id);
  });

  it('lead.get returns default when the stored playbook is null and pins null switching to an empty default', async () => {
    const plain = await executeCommand(db, 'lead.ingest', {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
    }, context(accountA)) as { lead_id: string };
    const plainGot = await executeQuery(db, 'lead.get', {
      lead_id: plain.lead_id,
    }, context(accountA)) as { playbook: string };
    expect(plainGot.playbook).toBe('default');

    const visit = await executeCommand(db, 'assistant_config.create', {
      playbook: 'property_visit',
    }, settingsContext(accountA)) as { config_id: string };
    const lead = await executeCommand(db, 'lead.ingest', {
      contacts: [{ kind: 'email', value: 'ana2@example.test' }],
      source: 'api',
      playbook: 'property_visit',
    }, context(accountA)) as { lead_id: string };
    await executeCommand(db, 'message.receive', {
      lead_id: lead.lead_id,
      body: 'hola',
    }, context(accountA));
    const [pinned] = await db.select().from(conversations)
      .where(eq(conversations.leadId, lead.lead_id));
    expect(pinned?.assistantConfigId).toBe(visit.config_id);

    await executeCommand(db, 'lead.ingest', {
      contacts: [{ kind: 'email', value: 'ana2@example.test' }],
      source: 'api',
      playbook: 'default',
    }, context(accountA));
    const [session] = await db.select().from(conversations)
      .where(eq(conversations.leadId, lead.lead_id));
    expect(session?.assistantConfigId).toBeNull();
    const [stored] = await db.select().from(leads).where(eq(leads.id, lead.lead_id));
    expect(stored?.playbook).toBeNull();
    const got = await executeQuery(db, 'lead.get', {
      lead_id: lead.lead_id,
    }, context(accountA)) as { playbook: string };
    expect(got.playbook).toBe('default');
  });

  async function seedProperty(accountId: string, ref: { ref_source: string; ref_id: string } | null = null) {
    const result = await executeCommand(db, 'property.upsert', {
      kind: 'unit',
      name: 'Depto Polanco',
      active: true,
      ...(ref ?? {}),
    }, {
      accountId,
      actor: { type: 'api_key', id: 'test_key' },
      correlationId: 'test_property',
      scopes: ['properties:write'],
    }) as { property_id: string };
    return result.property_id;
  }

  it('anchors a lead by property ref and keeps the anchor on re-ingest without property', async () => {
    const propertyId = await seedProperty(accountA, { ref_source: 'host-app', ref_id: 'listing-1' });
    const lead = await ingest(db, accountA, {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
      property: { ref_source: 'host-app', ref_id: 'listing-1' },
    });
    const got = await executeQuery(db, 'lead.get', {
      lead_id: lead.output.lead_id,
    }, context(accountA)) as { anchor_property_id: string | null };
    expect(got.anchor_property_id).toBe(propertyId);

    await ingest(db, accountA, {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
    });
    const kept = await executeQuery(db, 'lead.get', {
      lead_id: lead.output.lead_id,
    }, context(accountA)) as { anchor_property_id: string | null };
    expect(kept.anchor_property_id).toBe(propertyId);
  });

  it('anchors a lead by property_id on create and replaces the anchor when given on re-ingest', async () => {
    const first = await seedProperty(accountA);
    const second = await seedProperty(accountA, { ref_source: 'host-app', ref_id: 'listing-2' });
    const lead = await ingest(db, accountA, {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
      property: { property_id: first },
    });
    const got = await executeQuery(db, 'lead.get', {
      lead_id: lead.output.lead_id,
    }, context(accountA)) as { anchor_property_id: string | null };
    expect(got.anchor_property_id).toBe(first);

    await ingest(db, accountA, {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
      property: { property_id: second },
    });
    const changed = await executeQuery(db, 'lead.get', {
      lead_id: lead.output.lead_id,
    }, context(accountA)) as { anchor_property_id: string | null };
    expect(changed.anchor_property_id).toBe(second);
  });

  it('rejects an unknown or other-account property anchor', async () => {
    const otherAccountProperty = await seedProperty(accountB, { ref_source: 'host-app', ref_id: 'listing-b' });
    await expect(ingest(db, accountA, {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
      property: { property_id: '018f0000-0000-7000-8000-000000000999' },
    })).rejects.toMatchObject({ code: 'invalid_input', message: 'property not found' });
    await expect(ingest(db, accountA, {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
      property: { ref_source: 'host-app', ref_id: 'missing' },
    })).rejects.toMatchObject({ code: 'invalid_input', message: 'property not found' });
    await expect(ingest(db, accountA, {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
      property: { property_id: otherAccountProperty },
    })).rejects.toMatchObject({ code: 'invalid_input', message: 'property not found' });
    expect(await db.select().from(leads)).toEqual([]);
  });

  it('stores a lead timezone, keeps it when omitted, clears it on null and refuses an unknown zone', async () => {
    const contacts = [{ kind: 'phone' as const, value: '55 1234 5678' }];
    const lead = await ingest(db, accountA, { contacts, source: 'api', timezone: 'Europe/Madrid' });
    const leadId = lead.output.lead_id;
    const read = () => executeQuery(db, 'lead.get', { lead_id: leadId }, context(accountA)) as Promise<{ timezone: string | null }>;
    expect(await read()).toMatchObject({ timezone: 'Europe/Madrid' });

    await ingest(db, accountA, { contacts, source: 'api' });
    expect(await read()).toMatchObject({ timezone: 'Europe/Madrid' });

    await expect(ingest(db, accountA, { contacts, source: 'api', timezone: 'Mars/Olympus' })).rejects.toThrow();
    expect(await read()).toMatchObject({ timezone: 'Europe/Madrid' });

    await ingest(db, accountA, { contacts, source: 'api', timezone: null });
    expect(await read()).toMatchObject({ timezone: null });
  });

  it('stores language, scope and qualification on create and returns them from lead.get', async () => {
    const propertyId = await seedProperty(accountA, { ref_source: 'host-app', ref_id: 'listing-3' });
    const result = await ingest(db, accountA, {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
      language: 'en',
      scope: { tags: ['fractional'], property: { ref_source: 'host-app', ref_id: 'listing-3' } },
      qualification: { budget_max: 900000, currency: 'USD' },
      lead_waiting: true,
    });
    const got = await executeQuery(db, 'lead.get', {
      lead_id: result.output.lead_id,
    }, context(accountA)) as { language: string | null; scope: { tags: string[]; property_id: string | null }; qualification: Record<string, unknown> };
    expect(got.language).toBe('en');
    expect(got.scope).toEqual({ tags: ['fractional'], property_id: propertyId });
    expect(got.qualification).toMatchObject({ budget_max: 900000, currency: 'USD' });
    expect(result.events.map((event) => event.type)).toEqual(['temari.lead.ingested.v1', 'temari.lead.qualified.v1']);
    expect(result.events[0]!.data).toMatchObject({ lead_waiting: true });
    expect(result.events[1]!.data).toMatchObject({ fields: ['budget_max', 'currency'] });
  });

  it('keeps language, scope and qualification when a reinquiry omits them, replaces the scope and clears it on null', async () => {
    const propertyId = await seedProperty(accountA);
    const contacts = [{ kind: 'phone' as const, value: '55 1234 5678' }];
    const lead = await ingest(db, accountA, {
      contacts,
      source: 'api',
      language: 'en',
      scope: { tags: ['fractional'] },
      qualification: { budget_max: 900000 },
    });
    const leadId = lead.output.lead_id;
    const read = () => executeQuery(db, 'lead.get', { lead_id: leadId }, context(accountA)) as Promise<{
      language: string | null; scope: { tags: string[]; property_id: string | null }; qualification: Record<string, unknown>;
    }>;

    const kept = await ingest(db, accountA, { contacts, source: 'api' });
    expect(kept.events.map((event) => event.type)).toEqual(['temari.lead.reinquired.v1']);
    expect(await read()).toMatchObject({ language: 'en', scope: { tags: ['fractional'], property_id: null }, qualification: { budget_max: 900000 } });

    const later = await ingest(db, accountA, { contacts, source: 'api', qualification: { timing: 'soon' } });
    expect(later.events.map((event) => event.type)).toEqual(['temari.lead.reinquired.v1', 'temari.lead.qualified.v1']);
    expect(await read()).toMatchObject({ qualification: { budget_max: 900000, timing: 'soon' } });

    await ingest(db, accountA, { contacts, source: 'api', scope: { property: { property_id: propertyId } } });
    expect((await read()).scope).toEqual({ tags: [], property_id: propertyId });

    await ingest(db, accountA, { contacts, source: 'api', scope: null });
    expect((await read()).scope).toEqual({ tags: [], property_id: null });
  });

  it('refuses a scope property of another account and writes nothing', async () => {
    const otherAccountProperty = await seedProperty(accountB, { ref_source: 'host-app', ref_id: 'listing-scope-b' });
    await expect(ingest(db, accountA, {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
      scope: { property: { property_id: otherAccountProperty } },
    })).rejects.toMatchObject({ code: 'invalid_input', message: 'property not found' });
    expect(await db.select().from(leads)).toEqual([]);
  });

  it('refuses a qualification with budget_min above budget_max and creates no lead', async () => {
    await expect(ingest(db, accountA, {
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
      qualification: { budget_min: 500, budget_max: 100 },
    })).rejects.toMatchObject({ code: 'invalid_input', message: 'budget_min must not exceed budget_max' });
    expect(await db.select().from(leads)).toEqual([]);
  });
});
