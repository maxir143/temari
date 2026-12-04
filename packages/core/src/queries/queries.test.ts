import { and, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  accountA,
  accountB,
  apiKeyActor,
  context,
  freshDb,
  seedLead,
} from '../conversations/test-support.ts';
import { messageReceiveHandler } from '../commands/message-receive.ts';
import { messageSendHandler } from '../commands/message-send.ts';
import type { Db } from '../db/client.ts';
import {
  activities,
  apiKeys,
  connections,
  conversations,
  leadContacts,
  leadInquiries,
  leads,
  memberships,
  messages,
  outbox,
  users,
} from '../db/schema.ts';
import { withAccount } from '../db/scope.ts';
import { CommandError } from '../errors.ts';
import type { CommandContext } from '../pipeline.ts';
import { newId } from '../ids.ts';
import { encodeLeadCursor } from './lead-list.ts';
import { executeQuery } from './pipeline.ts';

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
  email: string,
  role: 'owner' | 'agent' = 'owner',
): Promise<{ user_id: string; api_key_id: string }> {
  const userId = newId();
  const keyId = newId();
  await db.insert(users).values({ id: userId, email });
  await db.insert(memberships).values({ accountId, userId, role });
  await db.insert(apiKeys).values({
    id: keyId,
    accountId,
    createdByUserId: userId,
    name: 'Test key',
    prefix: 'tmr_test',
    keyHash: `hash-${keyId}`,
    scopes: ['leads:read', 'leads:write'],
  });
  return { user_id: userId, api_key_id: keyId };
}

function queryCtx(accountId: string, actorId = 'test_key'): CommandContext {
  return { ...context(accountId, { type: 'api_key' as const, id: actorId }), scopes: ['leads:read'] };
}

async function seedListLead(
  db: Db,
  person: (typeof people)[number],
  options: {
    updatedAt?: string;
    stage?: 'new' | 'contacted' | 'appointment' | 'trash';
    assistantState?: string;
    attributes?: Record<string, unknown>;
    message?: string;
    optOut?: boolean;
    accountId?: string;
  } = {},
): Promise<{ leadId: string; connectionId: string }> {
  const { leadId, connectionId } = await seedLead(db, {
    accountId: options.accountId,
    leadPhone: person.phone,
    leadEmail: person.email,
    assistantState: options.assistantState,
  });
  const updatedAt = new Date(options.updatedAt ?? '2026-12-04T12:00:00.000Z');
  await db.update(leads).set({
    name: person.name,
    stage: options.stage ?? 'new',
    attributes: options.attributes ?? {},
    createdAt: updatedAt,
    updatedAt,
  }).where(eq(leads.id, leadId));

  if (options.message) {
    const conversationId = newId();
    await db.insert(conversations).values({
      id: conversationId,
      accountId: options.accountId ?? accountA,
      leadId,
      channel: 'whatsapp',
      connectionId,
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
      sentBy: apiKeyActor,
      createdAt: updatedAt,
      updatedAt,
    });
  }
  return { leadId, connectionId };
}

describe('query pipeline and lead queries', () => {
  let db: Db;

  beforeEach(async () => {
    db = await freshDb();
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

  it('returns the account and the API key creator from account.me', async () => {
    const key = await seedApiKey(db, accountA, people[1]!.email);
    const result = await executeQuery(db, 'account.me', {}, queryCtx(accountA, key.api_key_id));

    expect(result).toEqual({
      account: {
        id: accountA,
        name: 'Test broker',
        country: 'MX',
        timezone: 'America/Mexico_City',
      },
      user: { id: key.user_id, email: people[1]!.email },
      role: 'owner',
      scopes: ['leads:read'],
    });
  });

  it('walks every lead exactly once with a keyset cursor and truncates the last message', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const { leadId } = await seedListLead(db, people[i]!, {
        message: i === 0 ? 'Hola'.padEnd(250, '!') : undefined,
      });
      ids.push(leadId);
    }

    const seen: string[] = [];
    const allItems: Array<{
      id: string;
      last_message: { body: string } | null;
      primary_phone: string | null;
    }> = [];
    let cursor: string | undefined;
    do {
      const result = await executeQuery(db, 'lead.list', { limit: 2, cursor }, queryCtx(accountA)) as {
        items: Array<{ id: string; last_message: { body: string } | null; primary_phone: string | null }>;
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
    expect(JSON.parse(Buffer.from(first.next_cursor!, 'base64url').toString('utf8'))).toEqual({
      updated_at: '2026-12-04T12:00:00.000456Z',
      id: ids[1],
    });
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
      { cursor: encodeLeadCursor({ updated_at: 'not-a-date', id: 'nope' }) },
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
      attributes: { qualification: { budget_min: 1_000_000, zone: 'Polanco' } },
    });
    await db.insert(leadInquiries).values({
      id: newId(),
      accountId: accountA,
      leadId,
      source: 'google_ads',
      attributes: { property_ref: 'prop-42' },
      createdAt: new Date('2026-12-03T12:00:00.000Z'),
    });
    const future = new Date('2026-12-10T12:00:00.000Z');
    await db.insert(activities).values([
      {
        id: newId(),
        accountId: accountA,
        leadId,
        kind: 'appointment',
        status: 'scheduled',
        startsAt: future,
        createdBy: apiKeyActor,
      },
      {
        id: newId(),
        accountId: accountA,
        leadId,
        kind: 'appointment',
        status: 'scheduled',
        startsAt: new Date('2026-12-01T12:00:00.000Z'),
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
      inquiries: Array<{ source: string; property_ref: string | null }>;
      appointments: Array<{ status: string; starts_at: string }>;
    };

    expect(result.id).toBe(leadId);
    expect(result.name).toBe(people[5]!.name);
    expect(result.primary_phone).toBe(people[5]!.phone);
    expect(result.primary_email).toBe(people[5]!.email);
    expect(result.contacts).toHaveLength(2);
    expect(result.qualification).toEqual({ budget_min: 1_000_000, zone: 'Polanco' });
    expect(result.inquiries).toEqual([{
      id: expect.any(String),
      source: 'google_ads',
      created_at: '2026-12-03T12:00:00.000Z',
      property_ref: 'prop-42',
    }]);
    expect(result.appointments).toHaveLength(1);
    expect(result.appointments[0]).toMatchObject({
      status: 'scheduled',
      starts_at: future.toISOString(),
    });
  });

  it('exposes an open opt-out intent on lead.get without crossing accounts', async () => {
    const { leadId: optedOutLeadId, connectionId: aConnectionId } = await seedLead(db, {
      leadPhone: people[0]!.phone,
      leadEmail: people[0]!.email,
    });
    const { leadId: cleanLeadId, connectionId: cleanConnectionId } = await seedLead(db, {
      leadPhone: people[1]!.phone,
      leadEmail: people[1]!.email,
    });
    const { leadId: bLeadId, connectionId: bConnectionId } = await seedLead(db, {
      accountId: accountB,
      leadPhone: people[2]!.phone,
      leadEmail: people[2]!.email,
    });
    await db.insert(conversations).values([
      {
        id: newId(),
        accountId: accountA,
        leadId: optedOutLeadId,
        channel: 'whatsapp',
        connectionId: aConnectionId,
        leadAddress: people[0]!.phone,
      },
      {
        id: newId(),
        accountId: accountA,
        leadId: optedOutLeadId,
        channel: 'email',
        connectionId: aConnectionId,
        leadAddress: people[0]!.email,
        optOutRequestedAt: new Date('2026-12-04T12:00:00.000Z'),
      },
      {
        id: newId(),
        accountId: accountA,
        leadId: cleanLeadId,
        channel: 'sms',
        connectionId: cleanConnectionId,
        leadAddress: people[1]!.phone,
      },
      {
        id: newId(),
        accountId: accountB,
        leadId: bLeadId,
        channel: 'whatsapp',
        connectionId: bConnectionId,
        leadAddress: people[2]!.phone,
        optOutRequestedAt: new Date('2026-12-04T12:00:00.000Z'),
      },
      // Owned by B but attached to A's lead id: A must ignore this intent.
      {
        id: newId(),
        accountId: accountB,
        leadId: cleanLeadId,
        channel: 'sms',
        connectionId: bConnectionId,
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
    const { leadId, connectionId } = await seedLead(db, {
      leadPhone: people[7]!.phone,
      leadEmail: people[7]!.email,
    });
    const conversationId = newId();
    await db.insert(conversations).values({
      id: conversationId,
      accountId: accountA,
      leadId,
      channel: 'email',
      connectionId,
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
      connection_id: connectionId,
      address: people[7]!.email,
      last_inbound_at: '2026-12-04T10:00:00.000Z',
    }]);
  });

  it('returns each conversation connection_id without crossing accounts', async () => {
    const { leadId, connectionId } = await seedLead(db, {
      leadPhone: people[7]!.phone,
      leadEmail: people[7]!.email,
    });
    const secondConnectionId = newId();
    await db.insert(connections).values({
      id: secondConnectionId,
      accountId: accountA,
      source: 'gmail',
      status: 'active',
      name: 'Second channel',
    });
    const { leadId: bLeadId, connectionId: bConnectionId } = await seedLead(db, {
      accountId: accountB,
      leadPhone: people[0]!.phone,
      leadEmail: people[0]!.email,
    });
    const firstConversationId = newId();
    const secondConversationId = newId();
    await db.insert(conversations).values([
      {
        id: firstConversationId,
        accountId: accountA,
        leadId,
        channel: 'whatsapp',
        connectionId,
        leadAddress: people[7]!.phone,
      },
      {
        id: secondConversationId,
        accountId: accountA,
        leadId,
        channel: 'email',
        connectionId: secondConnectionId,
        leadAddress: people[7]!.email,
      },
      // Owned by B but attached to A's lead id: neither reader may see the
      // other account's conversation or connection.
      {
        id: newId(),
        accountId: accountB,
        leadId,
        channel: 'sms',
        connectionId: bConnectionId,
        leadAddress: people[6]!.phone,
      },
      {
        id: newId(),
        accountId: accountB,
        leadId: bLeadId,
        channel: 'whatsapp',
        connectionId: bConnectionId,
        leadAddress: people[0]!.phone,
      },
    ]);

    const messagesFor = async (id: string, accountId = accountA) =>
      (await executeQuery(db, 'lead.messages', { lead_id: id }, queryCtx(accountId))) as {
        conversations: Array<{ id: string; connection_id: string }>;
      };

    const aResult = await messagesFor(leadId);
    expect(aResult.conversations).toHaveLength(2);
    expect(aResult.conversations).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: firstConversationId, connection_id: connectionId }),
      expect.objectContaining({ id: secondConversationId, connection_id: secondConnectionId }),
    ]));
    expect((await messagesFor(bLeadId, accountB)).conversations).toEqual([
      expect.objectContaining({ connection_id: bConnectionId }),
    ]);
    const bForALead = await messagesFor(leadId, accountB);
    expect(bForALead.conversations.map((item) => item.connection_id)).not.toContain(connectionId);
    expect(bForALead.conversations.map((item) => item.connection_id)).not.toContain(secondConnectionId);
  });

  it('keeps microsecond precision when paging lead.messages', async () => {
    const { leadId, connectionId } = await seedLead(db, {
      leadPhone: people[7]!.phone,
      leadEmail: people[7]!.email,
    });
    const conversationId = newId();
    await db.insert(conversations).values({
      id: conversationId,
      accountId: accountA,
      leadId,
      channel: 'email',
      connectionId,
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
    expect(JSON.parse(Buffer.from(first.next_cursor!, 'base64url').toString('utf8'))).toEqual({
      created_at: '2026-12-04T12:00:00.000456Z',
      id: ids[1],
    });
    expect(second.messages[0]?.created_at).toBe('2026-12-04T12:00:00.000Z');
  });

  it('scopes last_message and contact search to the reader account', async () => {
    const { leadId: aLeadId } = await seedListLead(db, people[2]!, {
      message: 'A-ONLY',
      updatedAt: '2026-12-04T12:00:00.000Z',
    });
    const { leadId: bLeadId, connectionId: bConnectionId } = await seedListLead(db, people[3]!, {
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
      channel: 'sms',
      connectionId: bConnectionId,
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
    const aKey = await seedApiKey(db, accountA, people[0]!.email);
    const bKey = await seedApiKey(db, accountB, people[1]!.email);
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
      account: { id: string };
      user: { id: string };
    };
    expect(accountBMe.account.id).toBe(accountB);
    expect(accountBMe.user.id).toBe(bKey.user_id);
    expect(accountBMe.user.id).not.toBe(aKey.user_id);
  });

  it('bumps leads.updated_at on message.send and message.receive', async () => {
    const sent = await seedLead(db, {
      leadPhone: people[0]!.phone,
      leadEmail: people[0]!.email,
      connectionSource: 'gmail',
    });
    const received = await seedLead(db, {
      leadPhone: '+525598765432',
      leadEmail: people[1]!.email,
    });
    const old = new Date('2026-01-01T00:00:00.000Z');
    await db.update(leads).set({ updatedAt: old }).where(and(eq(leads.id, sent.leadId), eq(leads.accountId, accountA)));
    await db.update(leads).set({ updatedAt: old }).where(and(eq(leads.id, received.leadId), eq(leads.accountId, accountA)));

    await withAccount(db, accountA, (tx) => messageSendHandler(tx, {
      lead_id: sent.leadId,
      channel: 'email',
      connection_id: sent.connectionId,
      to: people[0]!.email,
      body: 'Hola',
    }, context(accountA)));
    await withAccount(db, accountA, (tx) => messageReceiveHandler(tx, {
      connection_id: received.connectionId,
      channel: 'whatsapp',
      from: '+525598765432',
      body: 'Hola',
      provider_message_id: 'provider-bump-1',
      received_at: new Date().toISOString(),
    }, context(accountA)));

    const [sentLead] = await db.select().from(leads).where(eq(leads.id, sent.leadId));
    const [receivedLead] = await db.select().from(leads).where(eq(leads.id, received.leadId));
    expect(sentLead?.updatedAt.getTime()).toBeGreaterThan(old.getTime());
    expect(receivedLead?.updatedAt.getTime()).toBeGreaterThan(old.getTime());
    expect(sentLead?.stage).toBe('contacted');
    // The query sees the same bumped ordering.
    const list = await executeQuery(db, 'lead.list', {}, queryCtx(accountA)) as {
      items: Array<{ id: string }>;
    };
    expect(list.items.map((item) => item.id)).toContain(sent.leadId);
    expect(list.items.map((item) => item.id)).toContain(received.leadId);
  });

  it('does not bump updated_at when message.send fails before commit', async () => {
    const { leadId, connectionId } = await seedLead(db, {
      leadPhone: people[0]!.phone,
      leadEmail: people[0]!.email,
      connectionSource: 'gmail',
      connectionStatus: 'disabled',
    });
    const old = new Date('2026-01-01T00:00:00.000Z');
    await db.update(leads).set({ updatedAt: old }).where(eq(leads.id, leadId));

    await expect(withAccount(db, accountA, (tx) => messageSendHandler(tx, {
      lead_id: leadId,
      channel: 'email',
      connection_id: connectionId,
      to: people[0]!.email,
      body: 'Hola',
    }, context(accountA)))).rejects.toMatchObject({ code: 'invalid_input' });

    const [unchanged] = await db.select().from(leads).where(eq(leads.id, leadId));
    expect(unchanged?.updatedAt).toEqual(old);
  });

  it('does not write through a query', async () => {
    const before = await db.select().from(leads);
    await executeQuery(db, 'lead.list', {}, queryCtx(accountA));
    expect(await db.select().from(leads)).toEqual(before);
    expect(await db.select().from(outbox)).toEqual([]);
  });

  it('returns the full contact list on repeated reads', async () => {
    const { leadId } = await seedListLead(db, people[6]!);
    for (let i = 0; i < 2; i += 1) {
      const result = await executeQuery(db, 'lead.get', { lead_id: leadId }, queryCtx(accountA)) as {
        contacts: unknown[];
      };
      expect(result.contacts).toHaveLength(2);
    }
    expect(await db.select().from(leadContacts)).toHaveLength(2);
  });
});
