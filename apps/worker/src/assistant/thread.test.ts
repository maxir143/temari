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
  message: {
    channel: string; body: string; createdAt: Date;
    attachments?: Array<{
      kind: 'image' | 'audio' | 'video' | 'file';
      url: string;
      mime?: string;
      name?: string;
      caption?: string;
      transcript?: string;
    }>;
    direction?: 'inbound' | 'outbound'; status?: string; logged?: boolean;
  },
): Promise<void> {
  await seeded.db.insert(schema.messages).values({
    id: newId(),
    accountId: ACCOUNT,
    conversationId: seeded.conversationId,
    direction: message.direction ?? 'inbound',
    channel: message.channel,
    body: message.body,
    ...(message.attachments ? { attachments: message.attachments } : {}),
    status: message.status ?? 'received',
    ...(message.logged ? { logged: message.logged } : {}),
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

  it('appends attachment markers to bodies in list and search output', async () => {
    const seeded = await seed();
    await addMessage(seeded, {
      channel: 'whatsapp',
      body: 'Mira la foto',
      attachments: [{
        kind: 'image',
        url: 'https://files.example.com/fachada.jpg',
        caption: 'Sala <principal>',
      }],
      createdAt: new Date('2026-01-01T10:00:00Z'),
    });

    expect((await listMessages(actor(seeded), {})).messages[0]?.body)
      .toBe('Mira la foto [imagen: Sala \\u003cprincipal>]');
    expect((await searchMessages(actor(seeded), { term: 'foto' })).messages[0]?.body)
      .toBe('Mira la foto [imagen: Sala \\u003cprincipal>]');
  });

  it('falls back to names, mime types and placeholders in attachment markers', async () => {
    const seeded = await seed();
    await addMessage(seeded, {
      channel: 'whatsapp',
      body: '',
      attachments: [
        { kind: 'image', url: 'https://files.example.com/a.jpg', name: 'foto.jpg' },
        { kind: 'audio', url: 'https://files.example.com/a.ogg' },
        { kind: 'video', url: 'https://files.example.com/a.mp4' },
        { kind: 'file', url: 'https://files.example.com/a.bin', mime: 'application/pdf' },
      ],
      createdAt: new Date('2026-01-01T10:00:00Z'),
    });

    expect((await listMessages(actor(seeded), {})).messages[0]?.body)
      .toBe('[imagen: foto.jpg] [audio: sin transcripción] [video: sin descripción] [archivo: application/pdf]');
  });

  it('marks logged messages in list and search output', async () => {
    const seeded = await seed();
    await addMessage(seeded, {
      channel: 'email',
      body: 'Ficha enviada por el corredor',
      createdAt: new Date('2026-01-01T10:00:00Z'),
      direction: 'outbound',
      status: 'sent',
      logged: true,
    });

    expect((await listMessages(actor(seeded), {})).messages[0]?.body)
      .toMatch(/^\[registrado por el corredor, .+, email\] Ficha enviada por el corredor$/);
    expect((await searchMessages(actor(seeded), { term: 'Ficha' })).messages[0]?.body)
      .toContain('[registrado por el corredor, ');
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
