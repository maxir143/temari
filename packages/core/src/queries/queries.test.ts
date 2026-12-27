import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  apiKeyActor,
  context,
  seedLead as baseSeedLead,
} from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import {
  accounts,
  activities,
  apiKeys,
  conversations,
  leadContacts,
  leadInquiries,
  leadInterests,
  leads,
  messages,
  outbox,
  properties,
} from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { executeCommand, type CommandContext } from '../pipeline.ts';
import { newId } from '../ids.ts';
import { createTestAccount, createTestDb } from '../testing.ts';
import { encodeCursor } from './cursor.ts';
import { executeQuery } from './pipeline.ts';

let accountA: string;
let accountB: string;

function seedLead(db: Db, input: Parameters<typeof baseSeedLead>[1] = {}) {
  return baseSeedLead(db, { ...input, accountId: input.accountId ?? accountA });
}

// Faker fixtures (es_MX, seed 32): unique contact values per lead.
const people = [
  { name: 'Gonzalo', phone: '5457-505-790', email: 'mateo_vergaranoriega@hotmail.com' },
  { name: 'Ivan', phone: '526 763 452', email: 'claudio_santanaalmaraz16@hotmail.com' },
  { name: 'Yolanda', phone: '563951530', email: 'miranda.escamillasaavedra@hotmail.com' },
  { name: 'Patricia', phone: '554777225', email: 'mariacristina.borregoleyva@hotmail.com' },
  { name: 'Carmen', phone: '556.231.275', email: 'daniela37@gmail.com' },
  { name: 'Vicente', phone: '5272-095-759', email: 'ines.sevillanieto38@corpfolder.com' },
  { name: 'Isabel', phone: '500535180', email: 'matias.xairobelmonteirado@hotmail.com' },
  { name: 'César', phone: '502.387.348', email: 'cecilia.quinterocruzcaraballo@gmail.com' },
];

async function seedApiKey(
  db: Db,
  accountId: string,
): Promise<{ api_key_id: string }> {
  const keyId = newId();
  await db.insert(apiKeys).values({
    id: keyId,
    accountId,
    name: 'Test key',
    prefix: 'tmr_test',
    keyHash: `hash-${keyId}`,
    scopes: ['leads:read', 'leads:write'],
  });
  return { api_key_id: keyId };
}

function queryCtx(accountId: string, actorId = 'test_key'): CommandContext {
  return { ...context(accountId, { type: 'api_key' as const, id: actorId }), scopes: ['leads:read'] };
}

function ingestLeadCommand(
  db: Db,
  accountId: string,
  input: Record<string, unknown>,
): Promise<{ lead_id: string; created: boolean }> {
  return executeCommand(db, 'lead.ingest', input, context(accountId)) as Promise<{
    lead_id: string;
    created: boolean;
  }>;
}

async function seedListLead(
  db: Db,
  person: (typeof people)[number],
  options: {
    updatedAt?: string;
    stage?: 'new' | 'contacted' | 'appointment' | 'trash';
    assistantState?: string;
    qualification?: Record<string, unknown>;
    message?: string;
    sentBy?: typeof apiKeyActor;
    optOut?: boolean;
    accountId?: string;
  } = {},
): Promise<{ leadId: string }> {
  const { leadId } = await seedLead(db, {
    accountId: options.accountId,
    leadPhone: person.phone,
    leadEmail: person.email,
    assistantState: options.assistantState,
  });
  const updatedAt = new Date(options.updatedAt ?? '2026-12-04T12:00:00.000Z');
  await db.update(leads).set({
    name: person.name,
    stage: options.stage ?? 'new',
    qualification: options.qualification ?? {},
    createdAt: updatedAt,
    updatedAt,
  }).where(eq(leads.id, leadId));

  if (options.message) {
    const conversationId = newId();
    await db.insert(conversations).values({
      id: conversationId,
      accountId: options.accountId ?? accountA,
      leadId,
      channel: 'chat', service: 'whatsapp',
      leadAddress: person.phone,
      optOutRequestedAt: options.optOut ? updatedAt : null,
    });
    await db.insert(messages).values({
      id: newId(),
      accountId: options.accountId ?? accountA,
      conversationId,
      direction: 'outbound',
      body: options.message,
      status: 'sent',
      sentBy: options.sentBy ?? apiKeyActor,
      createdAt: updatedAt,
      updatedAt,
    });
  }
  return { leadId };
}

describe('query pipeline and lead queries', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
    accountA = (await createTestAccount(db, { email: 'broker-a@example.test' })).accountId;
    accountB = (await createTestAccount(db, { email: 'broker-b@example.test' })).accountId;
  });

  it('validates input, scopes reads and rejects a missing handler', async () => {
    const ctx = queryCtx(accountA);
    await expect(executeQuery(db, 'lead.list', { limit: 101 }, ctx)).rejects.toMatchObject({
      code: 'invalid_input',
    });
    await expect(executeQuery(db, 'lead.list', {}, {
      ...ctx,
      scopes: ['leads:write'],
    })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(executeQuery(db, 'lead.list', {}, ctx, {})).rejects.toMatchObject({
      code: 'unknown_command',
      message: 'No handler for query: lead.list',
    });
    expect(await db.select().from(outbox)).toEqual([]);
  });

  it('returns the account email and scopes from account.me', async () => {
    const key = await seedApiKey(db, accountA);
    const result = await executeQuery(db, 'account.me', {}, queryCtx(accountA, key.api_key_id));

    expect(result).toEqual({
      account: {
        id: accountA,
        email: 'broker-a@example.test',
        name: 'Test broker',
        country: 'MX',
        timezone: 'America/Mexico_City',
        first_contact: 'off',
        human_reply: 'stop_assistant',
        lead_ref_policy: 'first',
        visit_capacity: 1,
        ref_source: null,
        ref_id: null,
      },
      scopes: ['leads:read'],
    });

    const writeCtx = { ...context(accountA), scopes: ['connections:write' as const] };
    expect(await executeCommand(db, 'account.lead_ref_policy_set', { policy: 'latest' }, writeCtx))
      .toEqual({ policy: 'latest' });
    const changed = await executeQuery(db, 'account.me', {}, queryCtx(accountA, key.api_key_id)) as {
      account: { lead_ref_policy: string };
    };
    expect(changed.account.lead_ref_policy).toBe('latest');
  });

  it('account.me exposes account refs and metadata only on request', async () => {
    const key = await seedApiKey(db, accountA);
    await db.update(accounts).set({
      refSource: 'host',
      refId: 'account-1',
      metadata: { plan: 'pro' },
    }).where(eq(accounts.id, accountA));

    const plain = await executeQuery(db, 'account.me', {},
      queryCtx(accountA, key.api_key_id)) as { account: Record<string, unknown> };
    expect(plain.account).toMatchObject({ ref_source: 'host', ref_id: 'account-1' });
    expect(plain.account).not.toHaveProperty('metadata');

    const withMetadata = await executeQuery(db, 'account.me', { include_metadata: true },
      queryCtx(accountA, key.api_key_id)) as {
        account: { metadata?: Record<string, unknown> };
      };
    expect(withMetadata.account.metadata).toEqual({ plan: 'pro' });
  });

  it('walks every lead exactly once with a keyset cursor and truncates the last message', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const { leadId } = await seedListLead(db, people[i]!, {
        message: i === 0 ? 'Hola'.padEnd(250, '!') : undefined,
        ...(i === 0 ? { sentBy: { type: 'assistant' as const, id: 'assistant_01' } } : {}),
      });
      ids.push(leadId);
    }

    const seen: string[] = [];
    const allItems: Array<{
      id: string;
      last_message: { body: string; actor_type?: string } | null;
      primary_phone: string | null;
    }> = [];
    let cursor: string | undefined;
    do {
      const result = await executeQuery(db, 'lead.list', { limit: 2, cursor }, queryCtx(accountA)) as {
        items: Array<{ id: string; last_message: { body: string; actor_type?: string } | null; primary_phone: string | null }>;
        next_cursor: string | null;
      };
      allItems.push(...result.items);
      seen.push(...result.items.map((item) => item.id));
      cursor = result.next_cursor ?? undefined;
    } while (cursor);

    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
    expect(seen).toEqual([...ids].sort().reverse());
    const withMessage = allItems.find((item) => item.last_message !== null);
    expect(withMessage?.last_message?.body).toHaveLength(200);
    expect(withMessage?.last_message?.actor_type).toBe('assistant');
    expect(withMessage?.primary_phone).toBe(people[0]!.phone);
  });

  it('keeps microsecond precision when paging lead.list', async () => {
    const stamps = [
      '2026-12-04T12:00:00.000123+00',
      '2026-12-04T12:00:00.000456+00',
      '2026-12-04T12:00:00.000789+00',
    ];
    const ids: string[] = [];
    for (let i = 0; i < stamps.length; i += 1) {
      const { leadId } = await seedListLead(db, people[i]!);
      // JS Dates only hold milliseconds; write the microsecond values directly.
      await db.execute(sql`
        update leads set created_at = ${stamps[i]}, updated_at = ${stamps[i]}
        where id = ${leadId}
      `);
      ids.push(leadId);
    }

    const first = await executeQuery(db, 'lead.list', { limit: 2 }, queryCtx(accountA)) as {
      items: Array<{ id: string; updated_at: string }>;
      next_cursor: string | null;
    };
    expect(first.items.map((item) => item.id)).toEqual([ids[2], ids[1]]);
    expect(first.next_cursor).not.toBeNull();

    const second = await executeQuery(
      db,
      'lead.list',
      { limit: 2, cursor: first.next_cursor! },
      queryCtx(accountA),
    ) as { items: Array<{ id: string; updated_at: string }>; next_cursor: string | null };
    expect(second.items.map((item) => item.id)).toEqual([ids[0]]);
    expect(second.next_cursor).toBeNull();
    expect(second.items[0]?.updated_at).toBe('2026-12-04T12:00:00.000Z');
  });

  it('escapes LIKE wildcards and filters on contact values and attention', async () => {
    await seedListLead(db, people[2]!);
    await seedListLead(db, people[6]!, { stage: 'contacted' });
    await seedListLead(db, people[3]!, { assistantState: 'handoff' });
    await seedListLead(db, people[4]!, { message: 'Hola', optOut: true });

    const list = async (input: Record<string, unknown>) =>
      (await executeQuery(db, 'lead.list', input, queryCtx(accountA))) as {
        items: Array<{ id: string; name: string | null }>;
      };

    expect((await list({ q: '%' })).items).toEqual([]);
    expect((await list({ q: 'Yolanda_' })).items).toEqual([]);
    expect((await list({ q: 'Escamilla' })).items.map((item) => item.name)).toEqual(['Yolanda']);
    expect((await list({ q: '500535180' })).items.map((item) => item.name)).toEqual(['Isabel']);
    expect((await list({ stage: 'contacted' })).items.map((item) => item.name)).toEqual(['Isabel']);
    expect((await list({ attention: 'handoff' })).items.map((item) => item.name)).toEqual(['Patricia']);
    expect((await list({ attention: 'opt_out_requested' })).items.map((item) => item.name))
      .toEqual(['Carmen']);
  });

  it('rejects a malformed cursor', async () => {
    await expect(executeQuery(
      db,
      'lead.list',
      { cursor: encodeCursor({ updated_at: 'not-a-date', id: 'nope' }) },
      queryCtx(accountA),
    )).rejects.toMatchObject({ code: 'invalid_input' });

    for (const cursor of [
      'not base64 at all',
      Buffer.from('{broken json', 'utf8').toString('base64url'),
    ]) {
      await expect(executeQuery(
        db,
        'lead.list',
        { cursor },
        queryCtx(accountA),
      )).rejects.toMatchObject({ code: 'invalid_input' });
    }
  });

  it('rejects malformed message cursors without touching the database', async () => {
    const leadId = newId();
    for (const cursor of [
      '%garbage%',
      Buffer.from('null', 'utf8').toString('base64url'),
      Buffer.from(JSON.stringify({ created_at: 'not-a-date', id: 'nope' }), 'utf8')
        .toString('base64url'),
    ]) {
      await expect(executeQuery(
        db,
        'lead.messages',
        { lead_id: leadId, cursor },
        queryCtx(accountA),
      )).rejects.toMatchObject({ code: 'invalid_input' });
    }
    expect(await db.select().from(messages)).toEqual([]);
  });

  it('escapes backslashes in q as literal characters', async () => {
    const { leadId } = await seedListLead(db, people[7]!);
    await db.update(leads).set({ name: 'César\\_Smith' }).where(eq(leads.id, leadId));

    const list = async (q: string) => (await executeQuery(
      db,
      'lead.list',
      { q },
      queryCtx(accountA),
    )) as { items: Array<{ id: string }> };

    expect((await list('César\\_Smith')).items.map((item) => item.id)).toEqual([leadId]);
    expect((await list('César_Smith')).items).toEqual([]);
  });

  it('reads lead detail with contacts, qualification, inquiries and upcoming appointments', async () => {
    const { leadId } = await seedListLead(db, people[5]!, {
      qualification: { budget_min: 1_000_000, zone: 'Polanco' },
    });
    await db.insert(leadInquiries).values({
      id: newId(),
      accountId: accountA,
      leadId,
      source: 'csv',
      refSource: 'csv',
      refId: 'ref-42',
      metadata: { campaign: 'spring' },
      createdAt: new Date('2026-12-03T12:00:00.000Z'),
    });
    const past = new Date(Date.now() - 5 * 86_400_000);
    const future = new Date(Date.now() + 2 * 86_400_000);
    const propertyId = newId();
    await db.insert(properties).values({
      id: propertyId,
      accountId: accountA,
      kind: 'house',
      subtype: 'detached',
      name: 'Casa del Lead',
      active: true,
    });
    await db.insert(activities).values([
      {
        id: newId(),
        accountId: accountA,
        leadId,
        propertyId,
        kind: 'appointment',
        status: 'scheduled',
        startsAt: future,
        refSource: 'host',
        refId: 'appointment-1',
        createdBy: apiKeyActor,
      },
      {
        id: newId(),
        accountId: accountA,
        leadId,
        kind: 'appointment',
        status: 'scheduled',
        startsAt: past,
        createdBy: apiKeyActor,
      },
      {
        id: newId(),
        accountId: accountA,
        leadId,
        kind: 'appointment',
        status: 'cancelled',
        startsAt: future,
        createdBy: apiKeyActor,
      },
    ]);

    const result = await executeQuery(db, 'lead.get', { lead_id: leadId }, queryCtx(accountA)) as {
      id: string;
      name: string;
      primary_phone: string;
      primary_email: string;
      contacts: Array<{ kind: string; value: string }>;
      qualification: Record<string, unknown>;
      inquiries: Array<{
        source: string;
        ref_source: string | null;
        ref_id: string | null;
        metadata?: Record<string, unknown>;
      }>;
      appointments: Array<{
        status: string;
        starts_at: string;
        property_id: string | null;
        property_name: string | null;
        ref_source: string | null;
        ref_id: string | null;
        metadata?: unknown;
      }>;
    };

    expect(result.id).toBe(leadId);
    expect(result.name).toBe(people[5]!.name);
    expect(result.primary_phone).toBe(people[5]!.phone);
    expect(result.primary_email).toBe(people[5]!.email);
    expect(result.contacts).toHaveLength(2);
    expect(result.qualification).toEqual({ budget_min: 1_000_000, zone: 'Polanco' });
    expect(result.inquiries).toEqual([{
      id: expect.any(String),
      source: 'csv',
      ref_source: 'csv',
      ref_id: 'ref-42',
      created_at: '2026-12-03T12:00:00.000Z',
    }]);
    expect(result.appointments).toHaveLength(1);
    expect(result.appointments[0]).toMatchObject({
      status: 'scheduled',
      starts_at: future.toISOString(),
      property_id: propertyId,
      property_name: 'Casa del Lead',
      ref_source: 'host',
      ref_id: 'appointment-1',
    });
    expect(result.appointments[0]).not.toHaveProperty('metadata');
  });

  it('returns the 10 newest interests on lead.get with property name and both times', async () => {
    const { leadId } = await seedListLead(db, people[4]!);
    const base = Date.UTC(2026, 5, 1, 12);
    const propertyIds: string[] = [];
    for (let index = 0; index < 12; index += 1) {
      const propertyId = newId();
      propertyIds.push(propertyId);
      await db.insert(properties).values({
        id: propertyId,
        accountId: accountA,
        kind: 'house',
        name: `Casa ${index}`,
        active: true,
      });
    }
    await db.insert(leadInterests).values(propertyIds.map((propertyId, index) => ({
      accountId: accountA,
      leadId,
      propertyId,
      interestedAt: index % 2 === 0 ? new Date(base + index * 1000) : null,
      offeredAt: index % 2 === 0 ? null : new Date(base + index * 1000),
    })));

    const result = await executeQuery(db, 'lead.get', { lead_id: leadId }, queryCtx(accountA)) as {
      interests: Array<{
        property_id: string;
        name: string;
        interested_at: string | null;
        offered_at: string | null;
      }>;
    };

    expect(result.interests).toHaveLength(10);
    expect(result.interests.map((interest) => interest.property_id)).toEqual(
      propertyIds.slice(2).reverse(),
    );
    expect(result.interests[0]).toEqual({
      property_id: propertyIds[11]!,
      name: 'Casa 11',
      interested_at: null,
      offered_at: new Date(base + 11_000).toISOString(),
    });
    expect(result.interests[9]).toEqual({
      property_id: propertyIds[2]!,
      name: 'Casa 2',
      interested_at: new Date(base + 2000).toISOString(),
      offered_at: null,
    });
  });

  it('returns logged calls on lead.get with duration and direction', async () => {
    const { leadId } = await seedListLead(db, people[3]!);
    const startedAt = '2026-06-15T15:30:00.000-06:00';
    const logged = await executeCommand(db, 'call.log', {
      lead_id: leadId,
      started_at: startedAt,
      duration_seconds: 180,
      direction: 'outbound',
      performed_by: 'Ana Torres',
      note: 'Hablamos del precio y la visita.',
    }, context(accountA, apiKeyActor)) as { activity_id: string };

    const result = await executeQuery(db, 'lead.get', { lead_id: leadId }, queryCtx(accountA)) as {
      calls: Array<{
        activity_id: string;
        started_at: string;
        ended_at: string | null;
        duration_seconds: number | null;
        direction: string | null;
        performed_by: string | null;
        note: string | null;
        ref_source: string | null;
        ref_id: string | null;
      }>;
    };

    expect(result.calls).toEqual([{
      activity_id: logged.activity_id,
      started_at: new Date(startedAt).toISOString(),
      ended_at: new Date(new Date(startedAt).getTime() + 180_000).toISOString(),
      duration_seconds: 180,
      direction: 'outbound',
      performed_by: 'Ana Torres',
      note: 'Hablamos del precio y la visita.',
      ref_source: null,
      ref_id: null,
    }]);
  });

  it('exposes an open opt-out intent on lead.get without crossing accounts', async () => {
    const { leadId: optedOutLeadId } = await seedLead(db, {
      leadPhone: people[0]!.phone,
      leadEmail: people[0]!.email,
    });
    const { leadId: cleanLeadId } = await seedLead(db, {
      leadPhone: people[1]!.phone,
      leadEmail: people[1]!.email,
    });
    const { leadId: bLeadId } = await seedLead(db, {
      accountId: accountB,
      leadPhone: people[2]!.phone,
      leadEmail: people[2]!.email,
    });
    await db.insert(conversations).values([
      {
        // One session per lead: the intent lives on the lead's only conversation.
        id: newId(),
        accountId: accountA,
        leadId: optedOutLeadId,
        channel: 'chat', service: 'whatsapp',
        leadAddress: people[0]!.phone,
        optOutRequestedAt: new Date('2026-12-04T12:00:00.000Z'),
      },
      {
        id: newId(),
        accountId: accountA,
        leadId: cleanLeadId,
        channel: 'chat', service: 'sms',
        leadAddress: people[1]!.phone,
      },
      {
        id: newId(),
        accountId: accountB,
        leadId: bLeadId,
        channel: 'chat', service: 'whatsapp',
        leadAddress: people[2]!.phone,
        optOutRequestedAt: new Date('2026-12-04T12:00:00.000Z'),
      },
      // Owned by B but attached to A's lead id: A must ignore this intent.
      {
        id: newId(),
        accountId: accountB,
        leadId: cleanLeadId,
        channel: 'chat', service: 'sms',
        leadAddress: people[3]!.phone,
        optOutRequestedAt: new Date('2026-12-04T12:00:00.000Z'),
      },
    ]);

    const get = async (leadId: string, accountId = accountA) =>
      (await executeQuery(db, 'lead.get', { lead_id: leadId }, queryCtx(accountId))) as {
        opt_out_requested: boolean;
      };
    expect((await get(optedOutLeadId)).opt_out_requested).toBe(true);
    expect((await get(cleanLeadId)).opt_out_requested).toBe(false);
    expect((await get(bLeadId, accountB)).opt_out_requested).toBe(true);
    await expect(executeQuery(
      db,
      'lead.get',
      { lead_id: cleanLeadId },
      queryCtx(accountB),
    )).rejects.toMatchObject({ code: 'not_found' });
  });

  it('maps an unknown lead to not_found', async () => {
    await expect(executeQuery(
      db,
      'lead.get',
      { lead_id: newId() },
      queryCtx(accountA),
    )).rejects.toBeInstanceOf(CommandError);
    await expect(executeQuery(
      db,
      'lead.get',
      { lead_id: newId() },
      queryCtx(accountA),
    )).rejects.toMatchObject({ code: 'not_found' });
  });

  it('pages messages newest first without repeating a row', async () => {
    const { leadId } = await seedLead(db, {
      leadPhone: people[7]!.phone,
      leadEmail: people[7]!.email,
    });
    const conversationId = newId();
    await db.insert(conversations).values({
      id: conversationId,
      accountId: accountA,
      leadId,
      channel: 'email',
      leadAddress: people[7]!.email,
      lastInboundAt: new Date('2026-12-04T10:00:00.000Z'),
    });
    const createdAt = '2026-12-04T11:00:00.000Z';
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const id = newId();
      ids.push(id);
      await db.insert(messages).values({
        id,
        accountId: accountA,
        conversationId,
        direction: i % 2 === 0 ? 'inbound' : 'outbound',
        body: `Mensaje ${i}`,
        status: i % 2 === 0 ? 'received' : 'sent',
        sentBy: apiKeyActor,
        createdAt: new Date(createdAt),
        updatedAt: new Date(createdAt),
      });
    }

    const seen: string[] = [];
    let cursor: string | undefined;
    let conversationsSeen: unknown[] = [];
    do {
      const result = await executeQuery(
        db,
        'lead.messages',
        { lead_id: leadId, limit: 2, cursor },
        queryCtx(accountA),
      ) as {
        conversations: Array<{ id: string; last_inbound_at: string | null }>;
        messages: Array<{ id: string; actor_type?: string }>;
        next_cursor: string | null;
      };
      conversationsSeen = result.conversations;
      seen.push(...result.messages.map((message) => message.id));
      expect(result.messages.every((message) => message.actor_type === 'api_key')).toBe(true);
      cursor = result.next_cursor ?? undefined;
    } while (cursor);

    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
    expect(seen).toEqual([...ids].sort().reverse());
    expect(conversationsSeen).toEqual([{
      id: conversationId,
      channel: 'email',
      service: null,
      address: people[7]!.email,
      last_inbound_at: '2026-12-04T10:00:00.000Z',
    }]);
  });

  it('keeps microsecond precision when paging lead.messages', async () => {
    const { leadId } = await seedLead(db, {
      leadPhone: people[7]!.phone,
      leadEmail: people[7]!.email,
    });
    const conversationId = newId();
    await db.insert(conversations).values({
      id: conversationId,
      accountId: accountA,
      leadId,
      channel: 'email',
      leadAddress: people[7]!.email,
    });
    const stamps = [
      '2026-12-04T12:00:00.000123+00',
      '2026-12-04T12:00:00.000456+00',
      '2026-12-04T12:00:00.000789+00',
    ];
    const ids: string[] = [];
    for (let i = 0; i < stamps.length; i += 1) {
      const id = newId();
      ids.push(id);
      await db.insert(messages).values({
        id,
        accountId: accountA,
        conversationId,
        direction: 'inbound',
        body: `Mensaje ${i}`,
        status: 'received',
        sentBy: apiKeyActor,
        createdAt: new Date('2026-12-04T12:00:00.000Z'),
        updatedAt: new Date('2026-12-04T12:00:00.000Z'),
      });
      await db.execute(sql`
        update messages set created_at = ${stamps[i]}, updated_at = ${stamps[i]}
        where id = ${id}
      `);
    }

    const first = await executeQuery(
      db,
      'lead.messages',
      { lead_id: leadId, limit: 2 },
      queryCtx(accountA),
    ) as { messages: Array<{ id: string }>; next_cursor: string | null };
    expect(first.messages.map((message) => message.id)).toEqual([ids[2], ids[1]]);
    expect(first.next_cursor).not.toBeNull();

    const second = await executeQuery(
      db,
      'lead.messages',
      { lead_id: leadId, limit: 2, cursor: first.next_cursor! },
      queryCtx(accountA),
    ) as { messages: Array<{ id: string; created_at: string }>; next_cursor: string | null };
    expect(second.messages.map((message) => message.id)).toEqual([ids[0]]);
    expect(second.next_cursor).toBeNull();
    expect(second.messages[0]?.created_at).toBe('2026-12-04T12:00:00.000Z');
  });

  it('scopes last_message and contact search to the reader account', async () => {
    const { leadId: aLeadId } = await seedListLead(db, people[2]!, {
      message: 'A-ONLY',
      updatedAt: '2026-12-04T12:00:00.000Z',
    });
    const { leadId: bLeadId } = await seedListLead(db, people[3]!, {
      accountId: accountB,
      message: 'B-SECRET',
      updatedAt: '2026-12-04T13:00:00.000Z',
    });
    // The same phone exists in both accounts; each reader must see only its own lead.
    await db.insert(leadContacts).values({
      id: newId(),
      accountId: accountB,
      leadId: bLeadId,
      kind: 'phone',
      value: people[2]!.phone,
      isPrimary: false,
    });

    // A foreign conversation and message attached to A's lead id: neither the
    // conversation subquery nor the message subquery may cross the account line.
    const foreignConversationId = newId();
    await db.insert(conversations).values({
      id: foreignConversationId,
      accountId: accountB,
      leadId: aLeadId,
      channel: 'chat', service: 'sms',
      leadAddress: people[3]!.phone,
    });
    await db.insert(messages).values({
      id: newId(),
      accountId: accountB,
      conversationId: foreignConversationId,
      direction: 'inbound',
      body: 'B-LEAK',
      status: 'received',
      sentBy: apiKeyActor,
      createdAt: new Date('2026-12-04T14:00:00.000Z'),
      updatedAt: new Date('2026-12-04T14:00:00.000Z'),
    });

    const list = async (input: Record<string, unknown>, accountId = accountA) =>
      (await executeQuery(db, 'lead.list', input, queryCtx(accountId))) as {
        items: Array<{ id: string; last_message: { body: string } | null }>;
      };

    const aList = await list({});
    expect(aList.items.map((item) => item.id)).toEqual([aLeadId]);
    expect(aList.items[0]?.last_message?.body).toBe('A-ONLY');
    expect((await list({ q: people[3]!.email })).items).toEqual([]);
    expect((await list({ q: people[2]!.phone })).items.map((item) => item.id)).toEqual([aLeadId]);

    const bList = await list({}, accountB);
    expect(bList.items.map((item) => item.id)).toEqual([bLeadId]);
    expect(bList.items[0]?.last_message?.body).toBe('B-SECRET');
    expect((await list({ q: people[2]!.email }, accountB)).items).toEqual([]);
    expect((await list({ q: people[2]!.phone }, accountB)).items.map((item) => item.id))
      .toEqual([bLeadId]);
  });

  it('never lets account B read account A leads through any query', async () => {
    const bKey = await seedApiKey(db, accountB);
    const { leadId } = await seedListLead(db, people[2]!, { message: 'Hola' });
    const bCtx = queryCtx(accountB, bKey.api_key_id);

    expect((await executeQuery(db, 'lead.list', {}, bCtx)) as { items: unknown[] })
      .toMatchObject({ items: [] });
    await expect(executeQuery(db, 'lead.get', { lead_id: leadId }, bCtx))
      .rejects.toMatchObject({ code: 'not_found' });
    expect(await executeQuery(db, 'lead.messages', { lead_id: leadId }, bCtx)).toEqual({
      conversations: [],
      messages: [],
      next_cursor: null,
    });
    const accountBMe = await executeQuery(db, 'account.me', {}, bCtx) as {
      account: { id: string; email: string };
    };
    expect(accountBMe.account.id).toBe(accountB);
    expect(accountBMe.account.email).toBe('broker-b@example.test');
  });

  it('finds a lead by ref, returns its refs and not_found for an unknown ref', async () => {
    const lead = await ingestLeadCommand(db, accountA, {
      contacts: [{ kind: 'phone', value: people[0]!.phone }],
      source: 'api',
      ref_source: 'host-app',
      ref_id: 'host-1',
      metadata: { campaign: 'spring' },
    });

    const found = await executeQuery(db, 'lead.get', {
      ref_source: 'host-app',
      ref_id: 'host-1',
    }, queryCtx(accountA)) as {
      id: string;
      ref_source: string | null;
      ref_id: string | null;
      metadata?: Record<string, unknown>;
      external_refs: unknown[];
    };
    expect(found.id).toBe(lead.lead_id);
    expect(found.ref_source).toBe('host-app');
    expect(found.ref_id).toBe('host-1');
    expect(found).not.toHaveProperty('metadata');
    expect(found.external_refs).toEqual([
      { ref_source: 'host-app', ref_id: 'host-1', created_at: expect.any(String) },
    ]);

    const withMetadata = await executeQuery(db, 'lead.get', {
      lead_id: lead.lead_id,
      include_metadata: true,
    }, queryCtx(accountA)) as { metadata?: Record<string, unknown> };
    expect(withMetadata.metadata).toEqual({ campaign: 'spring' });

    await expect(executeQuery(db, 'lead.get', {
      ref_source: 'host-app',
      ref_id: 'missing',
    }, queryCtx(accountA))).rejects.toMatchObject({
      code: 'not_found',
      message: 'lead not found',
    });
  });

  it('refuses lead.get without exactly one of lead_id or ref_source + ref_id', async () => {
    const lead = await ingestLeadCommand(db, accountA, {
      contacts: [{ kind: 'phone', value: '55 2222 3333' }],
      source: 'api',
    });
    const ref = { ref_source: 'host-app', ref_id: 'host-1' };

    for (const input of [{}, { lead_id: lead.lead_id, ...ref }, {
      lead_id: lead.lead_id, ref_source: 'host-app',
    }, { ref_source: 'host-app' }]) {
      await expect(executeQuery(db, 'lead.get', input, queryCtx(accountA)))
        .rejects.toMatchObject({ code: 'invalid_input' });
    }
  });

  it('filters lead.list by ref_source and optional ref_id', async () => {
    const first = await ingestLeadCommand(db, accountA, {
      contacts: [{ kind: 'phone', value: people[0]!.phone }],
      source: 'api',
      ref_source: 'host-a',
      ref_id: 'one',
    });
    const second = await ingestLeadCommand(db, accountA, {
      contacts: [{ kind: 'phone', value: '55 2222 3333' }],
      source: 'api',
      ref_source: 'host-a',
      ref_id: 'two',
    });
    const third = await ingestLeadCommand(db, accountA, {
      contacts: [{ kind: 'phone', value: '55 3333 4444' }],
      source: 'api',
      ref_source: 'host-b',
      ref_id: 'one',
    });

    const list = async (input: Record<string, unknown>, accountId = accountA) =>
      (await executeQuery(db, 'lead.list', input, queryCtx(accountId))) as {
        items: Array<{ id: string; ref_source: string | null; ref_id: string | null }>;
      };
    const ids = (result: { items: Array<{ id: string }> }) =>
      result.items.map((item) => item.id).sort();

    expect(ids(await list({ ref_source: 'host-a' })))
      .toEqual([first.lead_id, second.lead_id].sort());
    expect(ids(await list({ ref_source: 'host-a', ref_id: 'one' })))
      .toEqual([first.lead_id]);
    expect(ids(await list({ ref_source: 'host-b', ref_id: 'one' })))
      .toEqual([third.lead_id]);
    expect(ids(await list({ ref_source: 'host-a', ref_id: 'nope' }))).toEqual([]);
    const listed = await list({ ref_source: 'host-a', ref_id: 'one' });
    expect(listed.items[0]).toMatchObject({ ref_source: 'host-a', ref_id: 'one' });
    expect(listed.items[0]).not.toHaveProperty('metadata');
    const withMetadata = await executeQuery(db, 'lead.list', {
      ref_source: 'host-a', ref_id: 'one', include_metadata: true,
    }, queryCtx(accountA)) as { items: Array<{ metadata?: Record<string, unknown> }> };
    expect(withMetadata.items[0]).toHaveProperty('metadata');
    await expect(executeQuery(db, 'lead.list', { ref_id: 'one' }, queryCtx(accountA)))
      .rejects.toMatchObject({ code: 'invalid_input' });
  });

  it('keeps a lead external ref invisible to another account', async () => {
    const leadA = await ingestLeadCommand(db, accountA, {
      contacts: [{ kind: 'phone', value: people[0]!.phone }],
      source: 'api',
      ref_source: 'shared-host',
      ref_id: 'shared-ref',
    });

    await expect(executeQuery(db, 'lead.get', {
      ref_source: 'shared-host',
      ref_id: 'shared-ref',
    }, queryCtx(accountB))).rejects.toMatchObject({
      code: 'not_found',
      message: 'lead not found',
    });
    const bList = await executeQuery(db, 'lead.list', {
      ref_source: 'shared-host',
    }, queryCtx(accountB)) as { items: unknown[] };
    expect(bList.items).toEqual([]);

    const leadB = await ingestLeadCommand(db, accountB, {
      contacts: [{ kind: 'phone', value: '55 2222 3333' }],
      source: 'api',
      ref_source: 'shared-host',
      ref_id: 'shared-ref',
    });
    expect(leadB.created).toBe(true);
    expect(leadB.lead_id).not.toBe(leadA.lead_id);
    const bOwn = await executeQuery(db, 'lead.list', {
      ref_source: 'shared-host',
      ref_id: 'shared-ref',
    }, queryCtx(accountB)) as { items: Array<{ id: string }> };
    expect(bOwn.items.map((item) => item.id)).toEqual([leadB.lead_id]);
  });

  it('filters lead.list by tag within the account and pages the result', async () => {
    const broker = await ingestLeadCommand(db, accountA, {
      contacts: [{ kind: 'phone', value: '55 4444 0001' }], source: 'api',
    });
    const otherBroker = await ingestLeadCommand(db, accountA, {
      contacts: [{ kind: 'phone', value: '55 4444 0002' }], source: 'api',
    });
    const seller = await ingestLeadCommand(db, accountA, {
      contacts: [{ kind: 'phone', value: '55 4444 0003' }], source: 'api',
    });
    const complaint = await ingestLeadCommand(db, accountA, {
      contacts: [{ kind: 'phone', value: '55 4444 0004' }], source: 'api',
    });
    const otherAccount = await ingestLeadCommand(db, accountB, {
      contacts: [{ kind: 'phone', value: '55 4444 0005' }], source: 'api',
    });
    await executeCommand(db, 'conversation.tag', { lead_id: broker.lead_id, tag: 'broker' }, context(accountA, apiKeyActor));
    await executeCommand(db, 'conversation.tag', { lead_id: otherBroker.lead_id, tag: 'broker' }, context(accountA, apiKeyActor));
    await executeCommand(db, 'conversation.tag', { lead_id: seller.lead_id, tag: 'seller' }, context(accountA, apiKeyActor));
    await executeCommand(db, 'conversation.tag', { lead_id: complaint.lead_id, tag: 'complaint' }, context(accountA, apiKeyActor));
    await executeCommand(db, 'conversation.tag', { lead_id: otherAccount.lead_id, tag: 'broker' }, context(accountB, apiKeyActor));

    const list = async (input: Record<string, unknown>, accountId = accountA) =>
      (await executeQuery(db, 'lead.list', input, queryCtx(accountId))) as {
        items: Array<{ id: string; tags: string[] }>;
        next_cursor: string | null;
      };

    const brokers = await list({ tag: 'broker' });
    expect(brokers.items.map((item) => item.id).sort())
      .toEqual([broker.lead_id, otherBroker.lead_id].sort());
    expect((await list({ tag: 'broker' }, accountB)).items.map((item) => item.id))
      .toEqual([otherAccount.lead_id]);
    expect((await list({ tag: 'seller' })).items).toMatchObject([{ id: seller.lead_id, tags: ['seller'] }]);
    const all = await list({});
    expect(all.items.find((item) => item.id === complaint.lead_id)?.tags).toEqual(['complaint']);
    expect(all.items.find((item) => item.id === broker.lead_id)?.tags).toEqual(['broker']);

    const firstPage = await list({ tag: 'broker', limit: 1 });
    expect(firstPage.items).toHaveLength(1);
    expect(firstPage.next_cursor).not.toBeNull();
    const secondPage = await list({ tag: 'broker', limit: 1, cursor: firstPage.next_cursor! });
    expect([...firstPage.items, ...secondPage.items].map((item) => item.id).sort())
      .toEqual([broker.lead_id, otherBroker.lead_id].sort());
    expect(secondPage.next_cursor).toBeNull();
  });

  it('does not write through a query', async () => {
    const before = await db.select().from(leads);
    await executeQuery(db, 'lead.list', {}, queryCtx(accountA));
    expect(await db.select().from(leads)).toEqual(before);
    expect(await db.select().from(outbox)).toEqual([]);
  });
});
