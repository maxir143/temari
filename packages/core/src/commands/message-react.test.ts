import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { accountA, assistantActor, context, freshDb, seedLead, userActor } from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { conversations, messages, outbox } from '../db/schema.ts';
import { newId } from '../ids.ts';
import { executeCommand } from '../pipeline.ts';

type ReactOutput = { message_id: string; applied: boolean };

const react = (db: Db, input: Record<string, unknown>) =>
  executeCommand(db, 'message.react', input, context(accountA, userActor)) as Promise<ReactOutput>;

async function reactionOf(db: Db, messageId: string) {
  const [row] = await db.select({ reaction: messages.reaction }).from(messages).where(eq(messages.id, messageId));
  return row?.reaction;
}

async function eventCount(db: Db): Promise<number> {
  return (await db.select({ id: outbox.id }).from(outbox)).length;
}

describe('message.react', () => {
  it('sets, changes and clears the lead reaction on a message named by ref', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const received = await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Te confirmo la visita', channel: 'chat', ref_source: 'wa', ref_id: 'm1' },
      context(accountA, userActor),
    ) as { message_id: string };

    const set = await react(db, { ref_source: 'wa', ref_id: 'm1', emojis: ['👍'] });
    const changed = await react(db, { message_id: received.message_id, emojis: ['👍', '❤️'] });
    const cleared = await react(db, { message_id: received.message_id, emojis: [] });

    expect(set).toEqual({ message_id: received.message_id, applied: true });
    expect(changed.applied).toBe(true);
    expect(cleared.applied).toBe(true);
    const reaction = await reactionOf(db, received.message_id);
    expect(reaction?.emojis).toEqual([]);
    expect(reaction?.at).toEqual(expect.any(String));
  });

  it('ignores a late event older than the stored reaction', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const received = await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Hola', channel: 'chat' },
      context(accountA, userActor),
    ) as { message_id: string };
    await react(db, { message_id: received.message_id, emojis: ['🔥'], occurred_at: '2030-01-01T12:00:00Z' });

    const late = await react(db, { message_id: received.message_id, emojis: ['😂'], occurred_at: '2030-01-01T11:00:00Z' });

    expect(late).toEqual({ message_id: received.message_id, applied: false });
    expect((await reactionOf(db, received.message_id))?.emojis).toEqual(['🔥']);
  });

  it('emits no event and does not move the last inbound time', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const received = await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Gracias', channel: 'chat' },
      context(accountA, userActor),
    ) as { message_id: string };
    const [before] = await db.select().from(conversations).where(eq(conversations.leadId, leadId));
    const events = await eventCount(db);

    await react(db, { message_id: received.message_id, emojis: ['👍'] });

    expect(await eventCount(db)).toBe(events);
    const [after] = await db.select().from(conversations).where(eq(conversations.leadId, leadId));
    expect(after?.lastInboundAt?.getTime()).toBe(before?.lastInboundAt?.getTime());
  });

  it('refuses an unknown message as message_not_found and an actor that is not an api key', async () => {
    const db = await freshDb();
    await seedLead(db);

    await expect(react(db, { message_id: newId(), emojis: ['👍'] }))
      .rejects.toMatchObject({ code: 'not_found', message: 'message_not_found' });
    await expect(executeCommand(
      db,
      'message.react',
      { message_id: newId(), emojis: ['👍'] },
      context(accountA, assistantActor),
    )).rejects.toMatchObject({ code: 'forbidden' });
  });
});
