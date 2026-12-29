import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { accountA, assistantActor, context, freshDb, seedLead, userActor } from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { conversations, messages, outbox } from '../db/schema.ts';
import { newId } from '../ids.ts';
import { executeCommand } from '../pipeline.ts';

type EditOutput = { message_id: string; version: number; edited: boolean };

const edit = (db: Db, input: Record<string, unknown>) =>
  executeCommand(db, 'message.edit', input, context(accountA, userActor)) as Promise<EditOutput>;

async function eventTypes(db: Db): Promise<string[]> {
  const rows = await db.select({ type: outbox.type }).from(outbox);
  return rows.map((row) => row.type);
}

async function stored(db: Db, messageId: string) {
  const [row] = await db.select().from(messages).where(eq(messages.id, messageId));
  return row;
}

async function receiveHola(db: Db, leadId: string): Promise<string> {
  const received = await executeCommand(
    db,
    'message.receive',
    { lead_id: leadId, body: 'Hola', channel: 'chat' },
    context(accountA, userActor),
  ) as { message_id: string };
  return received.message_id;
}

describe('message.edit', () => {
  it('keeps every replaced text as a version: two edits give version 3 with both old texts in order', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const messageId = await receiveHola(db, leadId);

    const first = await edit(db, { message_id: messageId, body: 'Hola, quiero una cita' });
    const second = await edit(db, { message_id: messageId, body: 'Hola, mejor el jueves' });

    expect(first).toEqual({ message_id: messageId, version: 2, edited: true });
    expect(second).toEqual({ message_id: messageId, version: 3, edited: true });
    const row = await stored(db, messageId);
    expect(row?.body).toBe('Hola, mejor el jueves');
    expect(row?.versions.map((version) => version.body)).toEqual(['Hola', 'Hola, quiero una cita']);
    expect(row?.status).toBe('received');
  });

  it('writes nothing for the same body', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const messageId = await receiveHola(db, leadId);

    const same = await edit(db, { message_id: messageId, body: 'Hola' });

    expect(same).toEqual({ message_id: messageId, version: 1, edited: false });
    expect((await stored(db, messageId))?.versions).toEqual([]);
  });

  it('ignores an edit whose occurred_at is older than the newest version change', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const messageId = await receiveHola(db, leadId);
    await edit(db, { message_id: messageId, body: 'Hola, a las 5', occurred_at: '2030-01-01T12:00:00Z' });

    const late = await edit(db, { message_id: messageId, body: 'Hola, a las 4', occurred_at: '2030-01-01T11:00:00Z' });

    expect(late).toEqual({ message_id: messageId, version: 2, edited: false });
    expect((await stored(db, messageId))?.body).toBe('Hola, a las 5');
  });

  it('refuses an unknown message as message_not_found', async () => {
    const db = await freshDb();
    await seedLead(db);

    await expect(edit(db, { message_id: newId(), body: 'Hola' }))
      .rejects.toMatchObject({ code: 'not_found', message: 'message_not_found' });
  });

  it('refuses an actor that is not an api key or operator', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const messageId = await receiveHola(db, leadId);

    await expect(executeCommand(
      db,
      'message.edit',
      { message_id: messageId, body: 'Hola, cambio' },
      context(accountA, assistantActor),
    )).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('emits no received event; an edit to an opt-out word emits opt_out_requested only', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const messageId = await receiveHola(db, leadId);
    const [before] = await db.select().from(conversations).where(eq(conversations.leadId, leadId));

    await edit(db, { message_id: messageId, body: 'BAJA por favor' });

    const types = await eventTypes(db);
    expect(types.filter((type) => type === 'temari.message.received.v1')).toHaveLength(1);
    expect(types.filter((type) => type === 'temari.lead.opt_out_requested.v1')).toHaveLength(1);
    const [after] = await db.select().from(conversations).where(eq(conversations.leadId, leadId));
    expect(after?.optOutRequestedAt).not.toBeNull();
    expect(after?.leadEditedAt).not.toBeNull();
    expect(after?.lastInboundAt?.getTime()).toBe(before?.lastInboundAt?.getTime());
  });

  it('marks a lead edit without an opt-out as lead_edited_at only', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const messageId = await receiveHola(db, leadId);

    await edit(db, { message_id: messageId, body: 'Hola, me interesa el depa' });

    const [session] = await db.select().from(conversations).where(eq(conversations.leadId, leadId));
    expect(session?.leadEditedAt).not.toBeNull();
    expect(session?.optOutRequestedAt).toBeNull();
  });

  it('emits message.edited with the new version and no text; a no-op edit emits nothing', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const messageId = await receiveHola(db, leadId);
    const edited = async () => (await db.select({ envelope: outbox.envelope }).from(outbox)
      .where(eq(outbox.type, 'temari.message.edited.v1'))).map((row) => (row.envelope as { data: unknown }).data);

    await edit(db, { message_id: messageId, body: 'Hola' });
    expect(await edited()).toEqual([]);

    await edit(db, { message_id: messageId, body: 'Hola, quiero una cita' });
    await edit(db, { message_id: messageId, body: 'Hola, mejor el jueves' });

    expect(await edited()).toEqual([
      {
        lead_id: leadId,
        conversation_id: expect.any(String),
        message_id: messageId,
        direction: 'inbound',
        logged: false,
        version: 2,
        ref_source: null,
        ref_id: null,
      },
      expect.objectContaining({ message_id: messageId, version: 3 }),
    ]);
  });
});
