import { newId, type CommandContext, type Db } from '@temari/core';
import { createTestDb, schema } from '@temari/core/testing';
import { describe, expect, it } from 'vitest';
import { listMessages, mediaLinkMarkers, searchMessages, type ThreadActor } from './thread.ts';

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
    id: conversationId, accountId: ACCOUNT, leadId, channel: 'chat',
  });
  return { db, leadId, conversationId };
}

async function addMessage(
  seeded: Seed,
  message: {
    channel: string; service?: string | null; body: string; createdAt: Date;
    attachments?: Array<{
      type: 'image' | 'audio' | 'video' | 'web_page' | 'file';
      url: string;
      text?: string;
      metadata?: Record<string, unknown>;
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
    service: message.service ?? null,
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
    await addMessage(seeded, { channel: 'chat', service: 'whatsapp', body: 'uno por whatsapp', createdAt: new Date('2026-01-01T10:00:00Z') });
    await addMessage(seeded, { channel: 'chat', service: 'whatsapp', body: 'dos por whatsapp', createdAt: new Date('2026-01-01T11:00:00Z') });
    await addMessage(seeded, { channel: 'email', body: 'tres por correo', createdAt: new Date('2026-01-01T12:00:00Z') });

    expect(bodies(await listMessages(actor(seeded), { channel: 'chat' })))
      .toEqual(['dos por whatsapp', 'uno por whatsapp']);
    expect(bodies(await listMessages(actor(seeded), { limit: 1 })))
      .toEqual(['tres por correo']);
  });

  it('searches the thread by term, capped by limit and channel', async () => {
    const seeded = await seed();
    await addMessage(seeded, { channel: 'chat', service: 'whatsapp', body: 'busco en Polanco', createdAt: new Date('2026-01-01T10:00:00Z') });
    await addMessage(seeded, { channel: 'chat', service: 'whatsapp', body: 'Polanco otra vez', createdAt: new Date('2026-01-01T11:00:00Z') });
    await addMessage(seeded, { channel: 'email', body: 'Polanco por correo', createdAt: new Date('2026-01-01T12:00:00Z') });
    await addMessage(seeded, { channel: 'chat', service: 'whatsapp', body: 'busco en Roma', createdAt: new Date('2026-01-01T13:00:00Z') });

    expect(bodies(await searchMessages(actor(seeded), { term: 'polanco', channel: 'chat', limit: 1 })))
      .toEqual(['Polanco otra vez']);
  });

  it('cannot read past the cutover mark', async () => {
    const seeded = await seed();
    await addMessage(seeded, { channel: 'chat', body: 'viejo Polanco', createdAt: new Date('2026-01-01T10:00:00Z') });
    await addMessage(seeded, { channel: 'chat', body: 'nuevo Polanco', createdAt: new Date('2026-01-01T11:00:00Z') });
    const cut = { ...actor(seeded), since: '2026-01-01T10:30:00Z' };

    expect(bodies(await listMessages(cut, {}))).toEqual(['nuevo Polanco']);
    expect(bodies(await searchMessages(cut, { term: 'polanco' }))).toEqual(['nuevo Polanco']);
  });

  it('appends media markers to bodies in list and search output', async () => {
    const seeded = await seed();
    await addMessage(seeded, {
      channel: 'chat', service: 'whatsapp',
      body: 'Mira la foto',
      attachments: [{
        type: 'image',
        url: 'https://files.example.com/fachada.jpg',
        text: 'Sala <principal>',
      }],
      createdAt: new Date('2026-01-01T10:00:00Z'),
    });

    expect((await listMessages(actor(seeded), {})).messages[0]?.body)
      .toBe('Mira la foto [imagen: Sala \\u003cprincipal>]');
    expect((await searchMessages(actor(seeded), { term: 'foto' })).messages[0]?.body)
      .toBe('Mira la foto [imagen: Sala \\u003cprincipal>]');
  });

  it('renders web pages and no-text media markers from type, text and url', async () => {
    const seeded = await seed();
    await addMessage(seeded, {
      channel: 'chat', service: 'whatsapp',
      body: '',
      attachments: [
        { type: 'image', url: 'https://files.example.com/a.jpg' },
        { type: 'video', url: 'https://files.example.com/a.mp4' },
        { type: 'audio', url: 'https://files.example.com/a.ogg' },
        { type: 'web_page', url: 'https://files.example.com/ficha', text: 'Ficha del departamento' },
        { type: 'file', url: 'https://files.example.com/a.pdf' },
      ],
      createdAt: new Date('2026-01-01T10:00:00Z'),
    });

    expect((await listMessages(actor(seeded), {})).messages[0]?.body).toBe(
      '[imagen sin descripción: https://files.example.com/a.jpg]'
      + ' [video sin descripción: https://files.example.com/a.mp4]'
      + ' [audio sin descripción: https://files.example.com/a.ogg]'
      + ' [página web: Ficha del departamento]'
      + ' [archivo sin descripción: https://files.example.com/a.pdf]',
    );
    expect(mediaLinkMarkers([{
      type: 'web_page',
      url: 'https://files.example.com/a?x=<1>',
    }])).toBe('[página web sin descripción: https://files.example.com/a?x=\\u003c1>]');
  });

  it('never returns media metadata in list or search output', async () => {
    const seeded = await seed();
    await addMessage(seeded, {
      channel: 'chat', service: 'whatsapp',
      body: 'Fachada',
      attachments: [{
        type: 'image',
        url: 'https://files.example.com/fachada.jpg',
        text: 'Fachada',
        metadata: { secret_host_tag: 'no-debe-salir' },
      }],
      createdAt: new Date('2026-01-01T10:00:00Z'),
    });

    const listed = await listMessages(actor(seeded), {});
    const searched = await searchMessages(actor(seeded), { term: 'Fachada' });
    expect(listed.messages[0]?.attachments).toEqual([{
      type: 'image',
      url: 'https://files.example.com/fachada.jpg',
      text: 'Fachada',
    }]);
    expect(searched.messages[0]?.attachments).toEqual([{
      type: 'image',
      url: 'https://files.example.com/fachada.jpg',
      text: 'Fachada',
    }]);
    expect(JSON.stringify(listed)).not.toContain('no-debe-salir');
    expect(JSON.stringify(searched)).not.toContain('no-debe-salir');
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

    await addMessage(seeded, {
      channel: 'chat',
      service: 'whatsapp',
      body: 'Contrato firmado por el corredor',
      createdAt: new Date('2026-01-01T11:00:00Z'),
      direction: 'outbound',
      status: 'sent',
      logged: true,
    });
    expect((await listMessages(actor(seeded), {})).messages[0]?.body)
      .toMatch(/^\[registrado por el corredor, .+, whatsapp\] Contrato firmado por el corredor$/);
  });

  it('fails closed for another account', async () => {
    const seeded = await seed();
    await addMessage(seeded, { channel: 'chat', service: 'whatsapp', body: 'secreto', createdAt: new Date('2026-01-01T10:00:00Z') });

    expect(bodies(await listMessages(actor(seeded, OTHER_ACCOUNT), {}))).toEqual([]);
    expect(bodies(await searchMessages(actor(seeded, OTHER_ACCOUNT), { term: 'secreto' })))
      .toEqual([]);

    const noAccount: ThreadActor = {
      ...actor(seeded),
      ctx: { ...actor(seeded).ctx, accountId: null, scopes: [] },
    };
    await expect(listMessages(noAccount, {})).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('filters list and search by service within a channel', async () => {
    const seeded = await seed();
    await addMessage(seeded, { channel: 'chat', service: 'whatsapp', body: 'hola por whatsapp', createdAt: new Date('2026-01-01T10:00:00Z') });
    await addMessage(seeded, { channel: 'chat', service: 'telegram', body: 'hola por telegram', createdAt: new Date('2026-01-01T11:00:00Z') });

    expect(bodies(await listMessages(actor(seeded), { service: 'telegram' })))
      .toEqual(['hola por telegram']);
    expect(bodies(await searchMessages(actor(seeded), { term: 'hola', service: 'whatsapp' })))
      .toEqual(['hola por whatsapp']);
  });

  it('cuts older versions and quoted text to the body length', async () => {
    const seeded = await seed();
    const targetId = newId();
    const long = 'a'.repeat(600);
    await seeded.db.insert(schema.messages).values([
      {
        id: targetId, accountId: ACCOUNT, conversationId: seeded.conversationId,
        direction: 'outbound', channel: 'chat', body: long, status: 'sent',
        sentBy: { type: 'assistant', id: 'assistant' }, createdAt: new Date('2026-01-01T10:00:00Z'),
      },
      {
        id: newId(), accountId: ACCOUNT, conversationId: seeded.conversationId,
        direction: 'inbound', channel: 'chat', body: 'sí', status: 'received',
        sentBy: { type: 'system', id: 'lead' }, createdAt: new Date('2026-01-01T11:00:00Z'),
        meta: { reply_to: { message_id: targetId } },
        versions: [{ body: long, at: '2026-01-01T11:30:00Z' }],
      },
    ]);

    const [reply] = (await listMessages(actor(seeded), {})).messages;
    expect(reply?.previous_versions[0]?.body).toHaveLength(500);
    expect(reply?.reply_to?.text).toHaveLength(500);
  });
});
