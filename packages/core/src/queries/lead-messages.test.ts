import type { MessageMeta, MessageReaction, MessageVersion } from '@temari/contracts';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { executeCommand, newId, type CommandContext, type Db } from '../index.ts';
import { executeQuery } from './pipeline.ts';
import { accounts, conversations, leads, messages } from '../db/schema.ts';
import { createTestDb } from '../testing.ts';

const ACCOUNT = '018f0000-0000-7000-8000-00000000000a';
const OTHER_ACCOUNT = '018f0000-0000-7000-8000-00000000000b';

type Seed = { db: Db; leadId: string; conversationId: string };

async function seed(): Promise<Seed> {
  const db = await createTestDb();
  const leadId = newId();
  const conversationId = newId();
  await db.insert(accounts).values([
    { id: ACCOUNT, email: 'broker@example.test', name: 'Broker', country: 'MX', timezone: 'America/Mexico_City' },
    { id: OTHER_ACCOUNT, email: 'otro@example.test', name: 'Otro', country: 'MX', timezone: 'America/Mexico_City' },
  ]);
  await db.insert(leads).values({ id: leadId, accountId: ACCOUNT, stage: 'new' });
  await db.insert(conversations).values({
    id: conversationId, accountId: ACCOUNT, leadId, channel: 'chat',
  });
  return { db, leadId, conversationId };
}

async function addMessage(
  seeded: Seed,
  message: { channel: string; service?: string | null; body: string; createdAt: Date },
): Promise<string> {
  const id = newId();
  await seeded.db.insert(messages).values({
    id,
    accountId: ACCOUNT,
    conversationId: seeded.conversationId,
    direction: 'inbound',
    channel: message.channel,
    service: message.service ?? null,
    body: message.body,
    status: 'received',
    sentBy: { type: 'system', id: 'test' },
    createdAt: message.createdAt,
  });
  return id;
}

function ctx(accountId = ACCOUNT): CommandContext {
  return {
    accountId,
    actor: { type: 'assistant', id: 'assistant' },
    scopes: ['leads:read'],
    correlationId: 'query_test',
  };
}

type MessagesOutput = {
  messages: Array<{ id: string; body: string; category: string | null }>;
  next_cursor: string | null;
};

function bodies(output: unknown): string[] {
  return (output as MessagesOutput).messages.map((message) => message.body);
}

describe('lead.messages', () => {
  it('returns only the messages of the requested channel', async () => {
    const seeded = await seed();
    await addMessage(seeded, { channel: 'chat', body: 'te escribo por la app', createdAt: new Date('2026-01-01T10:00:00Z') });
    await addMessage(seeded, { channel: 'chat', service: 'whatsapp', body: 'te escribo por whatsapp', createdAt: new Date('2026-01-01T11:00:00Z') });

    const output = await executeQuery(seeded.db, 'lead.messages', {
      lead_id: seeded.leadId,
      channel: 'chat', service: 'whatsapp',
    }, ctx());

    expect(bodies(output)).toEqual(['te escribo por whatsapp']);
  });

  it('matches a body substring, case-insensitively', async () => {
    const seeded = await seed();
    await addMessage(seeded, { channel: 'chat', body: 'busco en Polanco', createdAt: new Date('2026-01-01T10:00:00Z') });
    await addMessage(seeded, { channel: 'chat', body: 'busco en Roma', createdAt: new Date('2026-01-01T11:00:00Z') });

    const output = await executeQuery(seeded.db, 'lead.messages', {
      lead_id: seeded.leadId,
      search: 'polanco',
    }, ctx());

    expect(bodies(output)).toEqual(['busco en Polanco']);
  });

  it('narrows by channel and search together', async () => {
    const seeded = await seed();
    await addMessage(seeded, { channel: 'chat', service: 'whatsapp', body: 'busco en Polanco', createdAt: new Date('2026-01-01T10:00:00Z') });
    await addMessage(seeded, { channel: 'email', body: 'busco en Polanco', createdAt: new Date('2026-01-01T11:00:00Z') });
    await addMessage(seeded, { channel: 'chat', service: 'whatsapp', body: 'busco en Roma', createdAt: new Date('2026-01-01T12:00:00Z') });

    const output = await executeQuery(seeded.db, 'lead.messages', {
      lead_id: seeded.leadId,
      channel: 'chat', service: 'whatsapp',
      search: 'Polanco',
    }, ctx());

    expect(bodies(output)).toEqual(['busco en Polanco']);
  });

  it('keeps cursor pagination over the filtered thread', async () => {
    const seeded = await seed();
    await addMessage(seeded, { channel: 'email', body: 'uno', createdAt: new Date('2026-01-01T10:00:00Z') });
    await addMessage(seeded, { channel: 'email', body: 'dos', createdAt: new Date('2026-01-01T11:00:00Z') });
    await addMessage(seeded, { channel: 'email', body: 'tres', createdAt: new Date('2026-01-01T12:00:00Z') });
    await addMessage(seeded, { channel: 'chat', body: 'ignorado', createdAt: new Date('2026-01-01T13:00:00Z') });

    const first = await executeQuery(seeded.db, 'lead.messages', {
      lead_id: seeded.leadId,
      channel: 'email',
      limit: 2,
    }, ctx()) as MessagesOutput;
    expect(bodies(first)).toEqual(['tres', 'dos']);
    expect(first.next_cursor).not.toBeNull();

    const second = await executeQuery(seeded.db, 'lead.messages', {
      lead_id: seeded.leadId,
      channel: 'email',
      limit: 2,
      cursor: first.next_cursor,
    }, ctx()) as MessagesOutput;
    expect(bodies(second)).toEqual(['uno']);
    expect(second.next_cursor).toBeNull();
  });

  it('returns only messages created at or after since', async () => {
    const seeded = await seed();
    await addMessage(seeded, { channel: 'chat', body: 'viejo', createdAt: new Date('2026-01-01T10:00:00Z') });
    await addMessage(seeded, { channel: 'chat', body: 'nuevo', createdAt: new Date('2026-01-01T11:00:00Z') });

    const output = await executeQuery(seeded.db, 'lead.messages', {
      lead_id: seeded.leadId,
      since: '2026-01-01T10:30:00.000Z',
    }, ctx());

    expect(bodies(output)).toEqual(['nuevo']);
  });

  it('keeps the sub-millisecond precision of since', async () => {
    const seeded = await seed();
    for (const [body, stamp] of [
      ['antes', '2026-01-01T10:30:00.000400Z'],
      ['despues', '2026-01-01T10:30:00.000600Z'],
    ] as const) {
      await seeded.db.insert(messages).values({
        id: newId(),
        accountId: ACCOUNT,
        conversationId: seeded.conversationId,
        direction: 'inbound',
        channel: 'chat',
        body,
        status: 'received',
        sentBy: { type: 'system', id: 'test' },
        createdAt: sql`${stamp}::timestamptz`,
      });
    }

    const output = await executeQuery(seeded.db, 'lead.messages', {
      lead_id: seeded.leadId,
      since: '2026-01-01T10:30:00.000500Z',
    }, ctx());

    expect(bodies(output)).toEqual(['despues']);
  });

  it('returns each message category and null for an inbound or human send', async () => {
    const seeded = await seed();
    const hostCtx: CommandContext = {
      ...ctx(),
      actor: { type: 'api_key', id: 'host-user' },
      scopes: ['leads:read', 'leads:write'],
    };
    await executeCommand(seeded.db, 'message.receive', {
      lead_id: seeded.leadId,
      body: 'Mensaje del lead',
      channel: 'chat',
    }, hostCtx);
    await executeCommand(seeded.db, 'message.reply', {
      lead_id: seeded.leadId,
      body: 'Respuesta humana',
    }, hostCtx);
    await executeCommand(seeded.db, 'message.reply', {
      lead_id: seeded.leadId,
      body: 'Respuesta del asistente',
    }, {
      ...ctx(),
      actor: { type: 'assistant', id: 'assistant' },
      scopes: ['leads:write'],
    });

    const output = await executeQuery(seeded.db, 'lead.messages', {
      lead_id: seeded.leadId,
    }, ctx()) as MessagesOutput;

    expect(output.messages.map((message) => ({ body: message.body, category: message.category })))
      .toEqual([
        { body: 'Respuesta del asistente', category: 'reply' },
        { body: 'Respuesta humana', category: null },
        { body: 'Mensaje del lead', category: null },
      ]);
  });

  it('returns refs and omits metadata unless include_metadata is true', async () => {
    const seeded = await seed();
    const hostCtx: CommandContext = {
      ...ctx(),
      actor: { type: 'api_key', id: 'host-user' },
      scopes: ['leads:read', 'leads:write'],
    };
    await executeCommand(seeded.db, 'message.receive', {
      lead_id: seeded.leadId,
      body: 'Hola desde el marketplace',
      channel: 'chat',
      ref_source: 'marketplace',
      ref_id: 'm-1',
      metadata: { origin: 'web' },
    }, hostCtx);
    await executeCommand(seeded.db, 'message.reply', {
      lead_id: seeded.leadId,
      body: 'Te atiendo por aquí',
    }, hostCtx);
    await executeCommand(seeded.db, 'message.receive', {
      lead_id: seeded.leadId,
      body: 'Mensaje sin ref',
      channel: 'chat',
    }, hostCtx);

    const output = await executeQuery(seeded.db, 'lead.messages', {
      lead_id: seeded.leadId,
    }, ctx()) as { messages: Array<Record<string, unknown>> };
    const [plain, reply, inbound] = output.messages;
    expect(plain).toMatchObject({ body: 'Mensaje sin ref', ref_source: null, ref_id: null });
    expect(plain).not.toHaveProperty('metadata');
    expect(reply).toMatchObject({
      body: 'Te atiendo por aquí',
      ref_source: null,
      ref_id: null,
    });
    expect(inbound).toMatchObject({
      body: 'Hola desde el marketplace',
      ref_source: 'marketplace',
      ref_id: 'm-1',
    });
    expect(inbound).not.toHaveProperty('metadata');

    const withMetadata = await executeQuery(seeded.db, 'lead.messages', {
      lead_id: seeded.leadId,
      include_metadata: true,
    }, ctx()) as { messages: Array<Record<string, unknown>> };
    expect(withMetadata.messages[2]).toMatchObject({
      body: 'Hola desde el marketplace',
      ref_source: 'marketplace',
      ref_id: 'm-1',
      metadata: { origin: 'web' },
    });
  });

  it('returns stored media links on each message', async () => {
    const seeded = await seed();
    const hostCtx: CommandContext = {
      ...ctx(),
      actor: { type: 'api_key', id: 'host-user' },
      scopes: ['leads:read', 'leads:write'],
    };
    const attachments = [{
      type: 'image' as const,
      url: 'https://files.example.com/fachada.jpg',
      text: 'Fachada',
      metadata: { width: 800 },
    }];
    await executeCommand(seeded.db, 'message.receive', {
      lead_id: seeded.leadId,
      channel: 'chat',
      attachments,
    }, hostCtx);

    const output = await executeQuery(seeded.db, 'lead.messages', {
      lead_id: seeded.leadId,
    }, ctx()) as { messages: Array<{ body: string; attachments: unknown }> };

    expect(output.messages[0]).toMatchObject({ body: '', attachments });
  });

  it('returns whether each message was logged', async () => {
    const seeded = await seed();
    await addMessage(seeded, { channel: 'email', body: 'normal', createdAt: new Date('2026-01-01T10:00:00Z') });
    await seeded.db.insert(messages).values({
      id: newId(),
      accountId: ACCOUNT,
      conversationId: seeded.conversationId,
      direction: 'outbound',
      channel: 'email',
      body: 'registrada',
      status: 'sent',
      logged: true,
      sentBy: { type: 'api_key', id: 'broker' },
      createdAt: new Date('2026-01-01T11:00:00Z'),
    });

    const output = await executeQuery(seeded.db, 'lead.messages', {
      lead_id: seeded.leadId,
    }, ctx()) as { messages: Array<{ body: string; logged: boolean }> };

    expect(output.messages.map((message) => [message.body, message.logged]))
      .toEqual([['registrada', true], ['normal', false]]);
  });

  it('reads nothing from another account\'s lead', async () => {
    const seeded = await seed();
    await addMessage(seeded, { channel: 'email', body: 'hola', createdAt: new Date('2026-01-01T10:00:00Z') });

    const output = await executeQuery(seeded.db, 'lead.messages', {
      lead_id: seeded.leadId,
    }, ctx(OTHER_ACCOUNT));

    expect(bodies(output)).toEqual([]);
  });
});

describe('lead.messages versions, reaction and reply_to', () => {
  async function insertRow(
    seeded: Seed,
    row: { body: string; createdAt: Date; meta?: MessageMeta; versions?: MessageVersion[]; reaction?: MessageReaction | null; deletedAt?: Date },
    conversationId = seeded.conversationId,
  ): Promise<string> {
    const id = newId();
    await seeded.db.insert(messages).values({
      id,
      accountId: ACCOUNT,
      conversationId,
      direction: 'inbound',
      channel: 'chat',
      body: row.body,
      status: 'received',
      sentBy: { type: 'system', id: 'test' },
      createdAt: row.createdAt,
      meta: row.meta ?? {},
      versions: row.versions ?? [],
      reaction: row.reaction ?? null,
      deletedAt: row.deletedAt ?? null,
    });
    return id;
  }

  type ReplyRow = { id: string; body: string; version: number; previous_versions: unknown[]; reaction: unknown; reply_to: unknown; deleted_at: string | null };
  const rowsOf = (output: unknown) => (output as { messages: ReplyRow[] }).messages;

  it('returns the version, the older texts and the reaction; an empty reaction reads as null', async () => {
    const seeded = await seed();
    const id = await insertRow(seeded, {
      body: 'Nueva versión',
      createdAt: new Date('2026-01-01T10:00:00Z'),
      versions: [{ body: 'Versión uno', at: '2026-01-01T10:01:00.000Z' }],
      reaction: { emojis: ['👍'], at: '2026-01-01T10:02:00.000Z' },
    });
    const cleared = await insertRow(seeded, {
      body: 'Otra',
      createdAt: new Date('2026-01-01T11:00:00Z'),
      reaction: { emojis: [], at: '2026-01-01T11:02:00.000Z' },
    });

    const rows = rowsOf(await executeQuery(seeded.db, 'lead.messages', { lead_id: seeded.leadId }, ctx()));

    const edited = rows.find((row) => row.id === id);
    expect(edited?.version).toBe(2);
    expect(edited?.previous_versions).toEqual([{ body: 'Versión uno', at: '2026-01-01T10:01:00.000Z' }]);
    expect(edited?.reaction).toEqual({ emojis: ['👍'], at: '2026-01-01T10:02:00.000Z' });
    expect(rows.find((row) => row.id === cleared)?.reaction).toBeNull();
  });

  it('marks a deleted message with deleted_at and still returns its text', async () => {
    const seeded = await seed();
    const deleted = await insertRow(seeded, {
      body: 'Ya no lo quiero',
      createdAt: new Date('2026-01-01T10:00:00Z'),
      deletedAt: new Date('2026-01-01T10:05:00Z'),
    });
    const kept = await insertRow(seeded, { body: 'Hola', createdAt: new Date('2026-01-01T11:00:00Z') });

    const rows = rowsOf(await executeQuery(seeded.db, 'lead.messages', { lead_id: seeded.leadId }, ctx()));

    expect(rows.find((row) => row.id === deleted)).toMatchObject({
      body: 'Ya no lo quiero',
      deleted_at: '2026-01-01T10:05:00.000Z',
    });
    expect(rows.find((row) => row.id === kept)?.deleted_at).toBeNull();
  });

  it('resolves a reply by id and by ref to this lead message, with its current body', async () => {
    const seeded = await seed();
    const target = await insertRow(seeded, {
      body: 'Te paso el precio', createdAt: new Date('2026-01-01T10:00:00Z'), meta: {}, versions: [],
    });
    await insertRow(seeded, {
      body: 'Sí', createdAt: new Date('2026-01-01T11:00:00Z'), meta: { reply_to: { message_id: target } },
    });
    await insertRow(seeded, {
      body: 'Y el martes', createdAt: new Date('2026-01-01T12:00:00Z'),
      meta: { reply_to: { ref_source: 'wa', ref_id: 'nope' } },
    });

    const rows = rowsOf(await executeQuery(seeded.db, 'lead.messages', { lead_id: seeded.leadId }, ctx()));

    expect(rows.find((row) => row.body === 'Sí')?.reply_to).toEqual({ message_id: target, ref_source: null, ref_id: null, text: 'Te paso el precio' });
  });

  it('keeps a text-only reply as the host sent it, and resolves a target that arrived later', async () => {
    const seeded = await seed();
    await insertRow(seeded, {
      body: 'Confirmo', createdAt: new Date('2026-01-01T11:00:00Z'),
      meta: { reply_to: { text: 'Le paso la cita' } },
    });
    const late = await insertRow(seeded, {
      body: 'Le paso la cita', createdAt: new Date('2026-01-01T12:00:00Z'),
    });
    await insertRow(seeded, {
      body: 'Gracias', createdAt: new Date('2026-01-01T13:00:00Z'),
      meta: { reply_to: { message_id: late } },
    });

    const rows = rowsOf(await executeQuery(seeded.db, 'lead.messages', { lead_id: seeded.leadId }, ctx()));

    expect(rows.find((row) => row.body === 'Confirmo')?.reply_to).toEqual({
      message_id: null, ref_source: null, ref_id: null, text: 'Le paso la cita',
    });
    expect(rows.find((row) => row.body === 'Gracias')?.reply_to).toEqual({
      message_id: late, ref_source: null, ref_id: null, text: 'Le paso la cita',
    });
  });

  it('never resolves to a message of another lead', async () => {
    const seeded = await seed();
    const otherLead = newId();
    const otherConversation = newId();
    await seeded.db.insert(leads).values({ id: otherLead, accountId: ACCOUNT, stage: 'new' });
    await seeded.db.insert(conversations).values({ id: otherConversation, accountId: ACCOUNT, leadId: otherLead, channel: 'chat' });
    const foreign = await insertRow(seeded, {
      body: 'Del otro cliente', createdAt: new Date('2026-01-01T10:00:00Z'),
    }, otherConversation);
    await insertRow(seeded, {
      body: 'Respondo', createdAt: new Date('2026-01-01T11:00:00Z'), meta: { reply_to: { message_id: foreign } },
    });

    const rows = rowsOf(await executeQuery(seeded.db, 'lead.messages', { lead_id: seeded.leadId }, ctx()));

    expect(rows.find((row) => row.body === 'Respondo')?.reply_to).toEqual({
      message_id: foreign, ref_source: null, ref_id: null, text: null,
    });
  });
});
