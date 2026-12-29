import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { accountA, assistantActor, context, freshDb, seedLead, userActor } from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { conversations, messages, outbox } from '../db/schema.ts';
import { newId } from '../ids.ts';
import { executeCommand } from '../pipeline.ts';

type DeleteOutput = { message_id: string; deleted: boolean };

const remove = (db: Db, input: Record<string, unknown>) =>
  executeCommand(db, 'message.delete', input, context(accountA, userActor)) as Promise<DeleteOutput>;
const edit = (db: Db, input: Record<string, unknown>) =>
  executeCommand(db, 'message.edit', input, context(accountA, userActor)) as Promise<{ edited: boolean }>;

async function stored(db: Db, messageId: string) {
  const [row] = await db.select().from(messages).where(eq(messages.id, messageId));
  return row;
}

async function receive(db: Db, leadId: string, body: string): Promise<string> {
  const received = await executeCommand(
    db,
    'message.receive',
    { lead_id: leadId, body, channel: 'chat' },
    context(accountA, userActor),
  ) as { message_id: string };
  return received.message_id;
}

describe('message.delete', () => {
  it('marks the message deleted once: a second delete writes nothing', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const messageId = await receive(db, leadId, 'Hola');

    const first = await remove(db, { message_id: messageId });
    const markedAt = (await stored(db, messageId))?.deletedAt;
    const second = await remove(db, { message_id: messageId });

    expect(first).toEqual({ message_id: messageId, deleted: true });
    expect(markedAt).toBeInstanceOf(Date);
    expect(second).toEqual({ message_id: messageId, deleted: false });
    expect((await stored(db, messageId))?.deletedAt).toEqual(markedAt);
  });

  it('keeps the text, its versions, attachments and status', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const messageId = await receive(db, leadId, 'Hola');
    await edit(db, { message_id: messageId, body: 'Hola, quiero una cita' });

    await remove(db, { message_id: messageId });

    const row = await stored(db, messageId);
    expect(row?.body).toBe('Hola, quiero una cita');
    expect(row?.versions.map((version) => version.body)).toEqual(['Hola']);
    expect(row?.attachments).toEqual([]);
    expect(row?.status).toBe('received');
  });

  it('writes nothing on a late edit of a deleted message: edited is false and the text stays', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const messageId = await receive(db, leadId, 'Hola');
    await remove(db, { message_id: messageId });

    const late = await edit(db, { message_id: messageId, body: 'Hola, mañana' });

    expect(late.edited).toBe(false);
    expect((await stored(db, messageId))?.body).toBe('Hola');
  });

  it('marks a logged outbound by its ref and emits no event or last_inbound_at change', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const inbound = await receive(db, leadId, 'Hola');
    const [before] = await db.select().from(conversations);
    const logged = await executeCommand(db, 'message.log', {
      lead_id: leadId,
      direction: 'outbound',
      channel: 'email',
      body: 'Le envié la ficha',
      occurred_at: '2030-01-01T10:00:00Z',
      ref_source: 'mail',
      ref_id: 'msg-1',
    }, context(accountA, userActor)) as { message_id: string };
    const events = await db.select().from(outbox);

    const output = await remove(db, { ref_source: 'mail', ref_id: 'msg-1' });

    expect(output).toEqual({ message_id: logged.message_id, deleted: true });
    expect((await stored(db, logged.message_id))?.deletedAt).toBeInstanceOf(Date);
    expect((await stored(db, inbound))?.deletedAt).toBeNull();
    expect(await db.select().from(outbox)).toHaveLength(events.length);
    const [after] = await db.select().from(conversations);
    expect(after?.lastInboundAt).toEqual(before?.lastInboundAt);
  });

  it('keeps a pending opt-out intent: only a person clears it', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const messageId = await receive(db, leadId, 'BAJA');
    const [pending] = await db.select().from(conversations);
    expect(pending?.optOutRequestedAt).toBeInstanceOf(Date);

    await remove(db, { message_id: messageId });

    const [after] = await db.select().from(conversations);
    expect(after?.optOutRequestedAt).toEqual(pending?.optOutRequestedAt);
  });

  it('refuses an actor that is not an api key or operator', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const messageId = await receive(db, leadId, 'Hola');

    await expect(executeCommand(
      db,
      'message.delete',
      { message_id: messageId },
      context(accountA, assistantActor),
    )).rejects.toMatchObject({ code: 'forbidden' });
    expect((await stored(db, messageId))?.deletedAt).toBeNull();
  });

  it('refuses an unknown message as message_not_found', async () => {
    const db = await freshDb();
    await seedLead(db);

    await expect(remove(db, { message_id: newId() }))
      .rejects.toMatchObject({ code: 'not_found', message: 'message_not_found' });
  });
});
