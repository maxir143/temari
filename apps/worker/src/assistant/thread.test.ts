import { newId, type CommandContext, type Db } from '@temari/core';
import { createTestDb, schema } from '@temari/core/testing';
import { describe, expect, it } from 'vitest';
import { listMessages, searchMessages, type ThreadActor } from './thread.ts';

const ACCOUNT = '018f0000-0000-7000-8000-00000000000a';
const OTHER_ACCOUNT = '018f0000-0000-7000-8000-00000000000b';

type Seed = { db: Db; leadId: string; conversationId: string };

async function seed(): Promise<Seed> {
  const db = await createTestDb();
  const leadId = newId();
  const conversationId = newId();
  await db.insert(schema.accounts).values([
    { id: ACCOUNT, email: 'broker@example.test', name: 'Broker', country: 'MX', timezone: 'America/Mexico_City' },
    { id: OTHER_ACCOUNT, email: 'otro@example.test', name: 'Otro', country: 'MX', timezone: 'America/Mexico_City' },
  ]);
  await db.insert(schema.leads).values({ id: leadId, accountId: ACCOUNT, stage: 'contacted' });
  await db.insert(schema.conversations).values({
    id: conversationId, accountId: ACCOUNT, leadId, channel: 'internal',
  });
  return { db, leadId, conversationId };
}

async function addMessage(
  seeded: Seed,
  message: { channel: string; body: string; createdAt: Date },
): Promise<void> {
  await seeded.db.insert(schema.messages).values({
    id: newId(),
    accountId: ACCOUNT,
    conversationId: seeded.conversationId,
    direction: 'inbound',
    channel: message.channel,
    body: message.body,
    status: 'received',
    sentBy: { type: 'system', id: 'test' },
    createdAt: message.createdAt,
  });
}

function actor(seeded: Seed, accountId = ACCOUNT): ThreadActor {
  const ctx: CommandContext = {
    accountId,
    actor: { type: 'assistant', id: 'assistant' },
    scopes: ['leads:read'],
    correlationId: 'thread_test',
  };
  return { db: seeded.db, ctx, leadId: seeded.leadId };
}

function bodies(page: { messages: Array<{ body: string }> }): string[] {
  return page.messages.map((message) => message.body);
}

describe('assistant message tools', () => {
  it('lists the newest messages of the lead, capped by limit and channel', async () => {
    const seeded = await seed();
    await addMessage(seeded, { channel: 'whatsapp', body: 'uno por whatsapp', createdAt: new Date('2026-01-01T10:00:00Z') });
    await addMessage(seeded, { channel: 'whatsapp', body: 'dos por whatsapp', createdAt: new Date('2026-01-01T11:00:00Z') });
    await addMessage(seeded, { channel: 'email', body: 'tres por correo', createdAt: new Date('2026-01-01T12:00:00Z') });

    expect(bodies(await listMessages(actor(seeded), { channel: 'whatsapp' })))
      .toEqual(['dos por whatsapp', 'uno por whatsapp']);
    expect(bodies(await listMessages(actor(seeded), { limit: 1 })))
      .toEqual(['tres por correo']);
  });

  it('searches the thread by term, capped by limit and channel', async () => {
    const seeded = await seed();
    await addMessage(seeded, { channel: 'whatsapp', body: 'busco en Polanco', createdAt: new Date('2026-01-01T10:00:00Z') });
    await addMessage(seeded, { channel: 'whatsapp', body: 'Polanco otra vez', createdAt: new Date('2026-01-01T11:00:00Z') });
    await addMessage(seeded, { channel: 'email', body: 'Polanco por correo', createdAt: new Date('2026-01-01T12:00:00Z') });
    await addMessage(seeded, { channel: 'whatsapp', body: 'busco en Roma', createdAt: new Date('2026-01-01T13:00:00Z') });

    expect(bodies(await searchMessages(actor(seeded), { term: 'polanco', channel: 'whatsapp', limit: 1 })))
      .toEqual(['Polanco otra vez']);
  });

  it('cannot read past the cutover mark', async () => {
    const seeded = await seed();
    await addMessage(seeded, { channel: 'internal', body: 'viejo Polanco', createdAt: new Date('2026-01-01T10:00:00Z') });
    await addMessage(seeded, { channel: 'internal', body: 'nuevo Polanco', createdAt: new Date('2026-01-01T11:00:00Z') });
    const cut = { ...actor(seeded), since: '2026-01-01T10:30:00Z' };

    expect(bodies(await listMessages(cut, {}))).toEqual(['nuevo Polanco']);
    expect(bodies(await searchMessages(cut, { term: 'polanco' }))).toEqual(['nuevo Polanco']);
  });

  it('fails closed for another account', async () => {
    const seeded = await seed();
    await addMessage(seeded, { channel: 'whatsapp', body: 'secreto', createdAt: new Date('2026-01-01T10:00:00Z') });

    expect(bodies(await listMessages(actor(seeded, OTHER_ACCOUNT), {}))).toEqual([]);
    expect(bodies(await searchMessages(actor(seeded, OTHER_ACCOUNT), { term: 'secreto' })))
      .toEqual([]);

    const noAccount: ThreadActor = {
      ...actor(seeded),
      ctx: { ...actor(seeded).ctx, accountId: null, scopes: [] },
    };
    await expect(listMessages(noAccount, {})).rejects.toMatchObject({ code: 'forbidden' });
  });
});
