import type { AssistantContext } from '@temari/core';
import { describe, expect, it } from 'vitest';
import { buildHistoryMessages, historyHasDeleted, historyHasMarks } from './shared.ts';
import { REPLY_PROMPT } from './prompts.ts';

type Message = AssistantContext['messages'][number];
type Reaction = AssistantContext['reactions'][number];

const LOCALE = 'es-MX';
const TZ = 'America/Mexico_City';
const at = (minutes: number) => new Date(Date.UTC(2030, 0, 7, 12, minutes));

function message(fields: Partial<Message> & Pick<Message, 'body' | 'createdAt'>): Message {
  return {
    id: `m-${fields.createdAt.getTime()}`,
    conversationId: 'c-1',
    direction: 'inbound',
    channel: 'chat',
    service: null,
    attachments: [],
    status: 'received',
    logged: false,
    sentBy: { type: 'system', id: 'lead' },
    meta: {},
    version: 1,
    replyTo: null,
    ...fields,
  } as Message;
}

const assistantLine = (fields: Partial<Message> & Pick<Message, 'body' | 'createdAt'>) => message({
  direction: 'outbound',
  status: 'sent',
  sentBy: { type: 'assistant', id: 'assistant' },
  ...fields,
});

function context(messages: Message[], reactions: Reaction[] = []): AssistantContext {
  return { messages, reactions, storedMessageCount: messages.length } as unknown as AssistantContext;
}

const history = (ctx: AssistantContext, contextFrom: Date | null = null) =>
  buildHistoryMessages(ctx, contextFrom, LOCALE, TZ).map((line) => line.content);

describe('buildHistoryMessages marks', () => {
  it('keeps a history without new data byte-identical', () => {
    const plain = context([
      message({ body: 'Hola, busco casa', createdAt: at(0) }),
      assistantLine({ body: 'Con gusto, ¿en qué zona?', createdAt: at(1) }),
    ]);

    expect(buildHistoryMessages(plain, null, LOCALE, TZ)).toEqual([
      { role: 'user', content: 'Hola, busco casa' },
      { role: 'assistant', content: 'Con gusto, ¿en qué zona?' },
    ]);
    expect(historyHasMarks(plain, null)).toBe(false);
  });

  it('labels channel and service only when the window mixes pairs, never a logged message', () => {
    const mixed = context([
      message({ body: 'Hola', service: 'whatsapp', createdAt: at(0) }),
      message({ body: 'Te escribo por correo', channel: 'email', createdAt: at(1) }),
      message({
        body: 'Ficha enviada', direction: 'outbound', status: 'sent', logged: true,
        channel: 'email', sentBy: { type: 'api_key', id: 'broker' }, createdAt: at(2),
      }),
    ]);

    const lines = history(mixed);
    expect(lines[0]).toBe('[whatsapp] Hola');
    expect(lines[1]).toBe('[email] Te escribo por correo');
    expect(lines[2]).toMatch(/^\[registrado por el corredor, .+, email\] Ficha enviada$/u);
  });

  it('labels an edited message with its version after the channel and before the quote', () => {
    const ctx = context([
      message({ body: 'Hola', service: 'whatsapp', createdAt: at(0) }),
      message({
        body: 'Quiero Casa Lirio', version: 3, createdAt: at(1), service: 'whatsapp',
        replyTo: { messageId: 'x', from: 'assistant', text: 'Casa Lirio tiene tres recámaras.' },
      }),
      message({ body: 'Correo', channel: 'email', createdAt: at(2) }),
    ]);

    expect(history(ctx)[1]).toBe(
      '[whatsapp] [editado, versión 3] [cita tu mensaje: "Casa Lirio tiene tres recámaras."] Quiero Casa Lirio',
    );
  });

  it('does not label a first version', () => {
    expect(history(context([message({ body: 'Hola', version: 1, createdAt: at(0) })])))
      .toEqual(['Hola']);
  });

  it.each([
    ['lead', 'cita su propio mensaje: "Del Valle"'],
    ['assistant', 'cita tu mensaje: "Del Valle"'],
    ['team', 'cita un mensaje del equipo: "Del Valle"'],
    [null, 'cita un mensaje: "Del Valle"'],
  ] as const)('words a quote from %s as the sender', (from, label) => {
    const ctx = context([message({
      body: 'Esa', createdAt: at(0),
      replyTo: { messageId: 'x', from, text: 'Del Valle' },
    })]);

    expect(history(ctx)).toEqual([`[${label}] Esa`]);
  });

  it('says so when the quoted message is not in the thread', () => {
    const ctx = context([message({
      body: 'Esa', createdAt: at(0),
      replyTo: { messageId: null, from: null, text: null },
    })]);

    expect(history(ctx)).toEqual(['[cita un mensaje que no tenemos] Esa']);
  });

  it('cuts a quoted text to 300 characters', () => {
    const ctx = context([message({
      body: 'Esa', createdAt: at(0),
      replyTo: { messageId: 'x', from: 'lead', text: 'b'.repeat(400) },
    })]);

    const [line] = history(ctx);
    expect(line).toContain(`"${'b'.repeat(300)}"`);
    expect(line).not.toContain('b'.repeat(301));
  });

  it('places each reaction as a user line in time order and after the cutover', () => {
    const ctx = context([
      message({ body: 'Viejo', createdAt: at(0) }),
      assistantLine({ body: 'Hola', createdAt: at(2) }),
      message({ body: 'Gracias', createdAt: at(4) }),
    ], [
      { emojis: ['👍'], at: at(-5), from: 'assistant', text: 'Muy viejo' },
      { emojis: ['👍'], at: at(1), from: 'assistant', text: 'Hola' },
      { emojis: ['❤️'], at: at(3), from: 'lead', text: 'Precio' },
    ]);

    expect(history(ctx)).toEqual([
      'Viejo',
      '[el lead reaccionó 👍 a tu mensaje: "Hola"]',
      'Hola',
      '[el lead reaccionó ❤️ a su propio mensaje: "Precio"]',
      'Gracias',
    ]);
    const reactionLines = buildHistoryMessages(ctx, null, LOCALE, TZ)
      .filter((line) => String(line.content).startsWith('[el lead reaccionó'));
    expect(reactionLines).toHaveLength(2);
    expect(reactionLines.every((line) => line.role === 'user')).toBe(true);
    expect(history(ctx, at(1))).toEqual([
      'Hola',
      '[el lead reaccionó ❤️ a su propio mensaje: "Precio"]',
      'Gracias',
    ]);
    expect(historyHasMarks(ctx, null)).toBe(true);
  });

  it('marks a deleted lead message and a deleted outbound after the channel label, keeping its text', () => {
    const ctx = context([
      message({ body: 'Quiero el depa', service: 'whatsapp', createdAt: at(0), deletedAt: at(5) }),
      assistantLine({ body: 'Te paso la ficha', service: 'whatsapp', createdAt: at(1), deletedAt: at(6) }),
      message({ body: 'Correo', channel: 'email', createdAt: at(2) }),
    ]);

    expect(history(ctx)[0]).toBe('[whatsapp] [eliminado por el lead] Quiero el depa');
    expect(history(ctx)[1]).toBe('[whatsapp] [eliminado] Te paso la ficha');
    expect(historyHasDeleted(ctx, null)).toBe(true);
  });

  it('has no deleted mark or prompt line when nothing was deleted', () => {
    const ctx = context([message({ body: 'Hola', createdAt: at(0) })]);

    expect(history(ctx)).toEqual(['Hola']);
    expect(historyHasDeleted(ctx, null)).toBe(false);
  });

  it('adds the deleted line to the prompt only when the history has a deleted message', () => {
    const input = {
      now: new Date('2030-01-07T16:00:00.000Z'),
      accountName: 'Cuadra Norte',
      leadName: 'Ana',
      presentation: 'asistente virtual de Cuadra Norte',
      agentName: null,
      qualification: {},
      locale: 'es-MX' as const,
      timeZone: TZ,
    };
    expect(REPLY_PROMPT.system({ ...input, historyDeleted: true })).toContain('ya no vale');
    expect(REPLY_PROMPT.system(input)).not.toContain('ya no vale');
  });

  it('adds the reading line to the prompt only when the history has a mark', () => {
    const input = {
      now: new Date('2030-01-07T16:00:00.000Z'),
      accountName: 'Cuadra Norte',
      leadName: 'Ana',
      presentation: 'asistente virtual de Cuadra Norte',
      agentName: null,
      qualification: {},
      locale: 'es-MX' as const,
      timeZone: TZ,
    };
    expect(REPLY_PROMPT.system({ ...input, historyMarks: true })).toContain('Una reacción puede significar sí');
    expect(REPLY_PROMPT.system(input)).not.toContain('Una reacción puede significar sí');
  });
});
