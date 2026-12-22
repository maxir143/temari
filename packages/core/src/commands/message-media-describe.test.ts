import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  accountA,
  accountB,
  apiKeyActor,
  assistantActor,
  context,
  freshDb,
  operatorActor,
  seedLead,
  userActor,
} from '../conversations/test-support.ts';
import { conversations, messages, outbox } from '../db/schema.ts';
import { newId } from '../ids.ts';
import { executeCommand } from '../pipeline.ts';

const FIRST_URL = 'https://files.example.com/fachada.jpg';
const SECOND_URL = 'https://files.example.com/sala.jpg';

async function seedMessage(
  db: Awaited<ReturnType<typeof freshDb>>,
  options: { accountId?: string; text?: string; secondText?: string } = {},
) {
  const accountId = options.accountId ?? accountA;
  const { leadId } = await seedLead(db, { accountId });
  const conversationId = newId();
  await db.insert(conversations).values({
    id: conversationId, accountId, leadId, channel: 'internal',
  });
  const messageId = newId();
  await db.insert(messages).values({
    id: messageId,
    accountId,
    conversationId,
    direction: 'inbound',
    channel: 'internal',
    body: '',
    attachments: [
      {
        type: 'image',
        url: FIRST_URL,
        ...(options.text === undefined ? {} : { text: options.text }),
      },
      {
        type: 'image',
        url: SECOND_URL,
        ...(options.secondText === undefined ? {} : { text: options.secondText }),
      },
    ],
    status: 'received',
    sentBy: { type: 'system', id: 'lead' },
  });
  return { messageId, leadId, conversationId };
}

async function stored(db: Awaited<ReturnType<typeof freshDb>>, messageId: string) {
  const [row] = await db.select().from(messages).where(eq(messages.id, messageId));
  return row;
}

describe('message.media_describe', () => {
  it('sets the text of one link, keeps the others and emits no event', async () => {
    const db = await freshDb();
    const { messageId } = await seedMessage(db);

    const output = await executeCommand(db, 'message.media_describe', {
      message_id: messageId,
      url: FIRST_URL,
      text: 'Fachada del departamento',
    }, context(accountA, userActor));

    expect(output).toEqual({ message_id: messageId });
    expect((await stored(db, messageId))?.attachments).toEqual([
      { type: 'image', url: FIRST_URL, text: 'Fachada del departamento' },
      { type: 'image', url: SECOND_URL },
    ]);
    expect(await db.select().from(outbox)).toEqual([]);
  });

  it('lets api_key and operator overwrite an existing description', async () => {
    const db = await freshDb();
    const { messageId } = await seedMessage(db, { text: 'Texto viejo' });

    await executeCommand(db, 'message.media_describe', {
      message_id: messageId, url: FIRST_URL, text: 'Texto de api_key',
    }, context(accountA, apiKeyActor));
    expect((await stored(db, messageId))?.attachments[0]?.text).toBe('Texto de api_key');

    await executeCommand(db, 'message.media_describe', {
      message_id: messageId, url: FIRST_URL, text: 'Texto de operador',
    }, context(accountA, operatorActor));
    expect((await stored(db, messageId))?.attachments[0]?.text).toBe('Texto de operador');
  });

  it('lets the assistant fill a link without text but refuses to overwrite', async () => {
    const db = await freshDb();
    const { messageId } = await seedMessage(db, { secondText: 'Ya descrito' });

    await executeCommand(db, 'message.media_describe', {
      message_id: messageId, url: FIRST_URL, text: 'Lo que dijo el lead',
    }, context(accountA, assistantActor));
    expect((await stored(db, messageId))?.attachments[0]?.text).toBe('Lo que dijo el lead');

    await expect(executeCommand(db, 'message.media_describe', {
      message_id: messageId, url: SECOND_URL, text: 'Intento de sobrescribir',
    }, context(accountA, assistantActor))).rejects.toMatchObject({
      code: 'invalid_input', message: 'already_described',
    });
    expect((await stored(db, messageId))?.attachments[1]?.text).toBe('Ya descrito');
  });

  it('refuses an unknown message, an unknown url and another account with not_found', async () => {
    const db = await freshDb();
    const { messageId } = await seedMessage(db);

    await expect(executeCommand(db, 'message.media_describe', {
      message_id: newId(), url: FIRST_URL, text: 'x',
    }, context(accountA, userActor))).rejects.toMatchObject({ code: 'not_found' });

    await expect(executeCommand(db, 'message.media_describe', {
      message_id: messageId, url: 'https://files.example.com/otra.jpg', text: 'x',
    }, context(accountA, userActor))).rejects.toMatchObject({ code: 'not_found' });

    await expect(executeCommand(db, 'message.media_describe', {
      message_id: messageId, url: FIRST_URL, text: 'x',
    }, context(accountB, userActor))).rejects.toMatchObject({ code: 'not_found' });
  });

  it('keeps both descriptions when two links are described concurrently', async () => {
    const db = await freshDb();
    const { messageId } = await seedMessage(db);

    await Promise.all([
      executeCommand(db, 'message.media_describe', {
        message_id: messageId, url: FIRST_URL, text: 'Fachada',
      }, context(accountA, userActor)),
      executeCommand(db, 'message.media_describe', {
        message_id: messageId, url: SECOND_URL, text: 'Sala',
      }, context(accountA, userActor)),
    ]);

    expect((await stored(db, messageId))?.attachments).toEqual([
      { type: 'image', url: FIRST_URL, text: 'Fachada' },
      { type: 'image', url: SECOND_URL, text: 'Sala' },
    ]);
  });
});
