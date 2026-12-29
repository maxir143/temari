import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  accountA,
  assistantActor,
  context,
  freshDb,
  operatorActor,
  seedLead,
  userActor,
} from '../conversations/test-support.ts';
import { conversations, leads, messages, outbox } from '../db/schema.ts';
import { executeCommand } from '../pipeline.ts';

const OCCURRED_AT = '2026-06-15T15:30:00.000-06:00';

describe('message.log', () => {
  it('stores a logged outbound with status sent and the given occurred_at', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    const logged = await executeCommand(db, 'message.log', {
      lead_id: leadId,
      direction: 'outbound',
      channel: 'email',
      body: 'Te envío la ficha por correo',
      occurred_at: OCCURRED_AT,
      subject: 'Ficha del departamento',
    }, context(accountA, userActor)) as {
      message_id: string; conversation_id: string; created: boolean;
    };

    expect(logged.created).toBe(true);
    const [stored] = await db.select().from(messages).where(eq(messages.id, logged.message_id));
    expect(stored).toMatchObject({
      conversationId: logged.conversation_id,
      direction: 'outbound',
      channel: 'email',
      body: 'Te envío la ficha por correo',
      status: 'sent',
      logged: true,
      sentBy: userActor,
      meta: { subject: 'Ficha del departamento' },
    });
    expect(stored?.createdAt.toISOString()).toBe(new Date(OCCURRED_AT).toISOString());
    const sessions = await db.select().from(conversations)
      .where(eq(conversations.id, logged.conversation_id));
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.channel).toBe('chat');
    expect(sessions[0]?.lastInboundAt).toBeNull();
    expect(await db.select().from(outbox)).toEqual([]);
  });

  it('stores a logged inbound as received without touching lead stage or last_inbound_at', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const lastInbound = new Date('2026-06-14T12:00:00.000Z');
    const sessionId = '018f0000-0000-7000-8000-0000000000c1';
    await db.insert(conversations).values({
      id: sessionId, accountId: accountA, leadId, channel: 'chat', lastInboundAt: lastInbound,
    });
    await db.update(leads).set({ stage: 'contacted' }).where(eq(leads.id, leadId));

    await executeCommand(db, 'message.log', {
      lead_id: leadId,
      direction: 'inbound',
      channel: 'chat', service: 'whatsapp',
      body: 'Ya te escribí por WhatsApp',
      occurred_at: '2026-06-15T18:00:00.000Z',
    }, context(accountA, userActor));

    const [lead] = await db.select().from(leads).where(eq(leads.id, leadId));
    expect(lead?.stage).toBe('contacted');
    const [session] = await db.select().from(conversations)
      .where(eq(conversations.id, sessionId));
    expect(session?.lastInboundAt).toEqual(lastInbound);
    expect(session?.channel).toBe('chat');
    expect(session?.leadAddress).toBeNull();
    const [stored] = await db.select().from(messages);
    expect(stored).toMatchObject({
      direction: 'inbound', channel: 'chat', service: 'whatsapp', status: 'received', logged: true,
    });
    expect(await db.select().from(outbox)).toEqual([]);
  });

  it('stores attachments with an empty body', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const attachments = [{
      type: 'image' as const,
      url: 'https://files.example.com/recibo.jpg',
      text: 'Recibo de apartado',
    }];

    const logged = await executeCommand(db, 'message.log', {
      lead_id: leadId,
      direction: 'outbound',
      channel: 'chat', service: 'whatsapp',
      occurred_at: OCCURRED_AT,
      attachments,
    }, context(accountA, userActor)) as { message_id: string };

    const [stored] = await db.select().from(messages).where(eq(messages.id, logged.message_id));
    expect(stored).toMatchObject({ body: '', attachments });
  });

  it('dedupes a repeated ref per account and stores nothing new', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const input = {
      lead_id: leadId,
      direction: 'outbound' as const,
      channel: 'email' as const,
      body: 'Te envío la ficha',
      occurred_at: OCCURRED_AT,
      ref_source: 'host-email',
      ref_id: 'mail-1',
    };

    const first = await executeCommand(
      db, 'message.log', input, context(accountA, userActor),
    ) as { message_id: string; conversation_id: string; created: boolean };
    const second = await executeCommand(
      db, 'message.log', input, context(accountA, userActor),
    ) as { message_id: string; conversation_id: string; created: boolean };

    expect(first.created).toBe(true);
    expect(second).toEqual({
      message_id: first.message_id,
      conversation_id: first.conversation_id,
      created: false,
    });
    expect(await db.select().from(messages)).toHaveLength(1);
    expect(await db.select().from(outbox)).toEqual([]);
  });

  it('forbids an assistant actor', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    await expect(executeCommand(db, 'message.log', {
      lead_id: leadId,
      direction: 'outbound',
      channel: 'chat',
      body: 'Hola',
      occurred_at: OCCURRED_AT,
    }, context(accountA, assistantActor))).rejects.toMatchObject({ code: 'forbidden' });
    expect(await db.select().from(messages)).toEqual([]);
  });

  it('accepts an operator actor', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    const logged = await executeCommand(db, 'message.log', {
      lead_id: leadId,
      direction: 'inbound',
      channel: 'voice',
      body: 'Llamada con el lead',
      occurred_at: OCCURRED_AT,
    }, context(accountA, operatorActor)) as { message_id: string; created: boolean };

    expect(logged.created).toBe(true);
    const [stored] = await db.select().from(messages).where(eq(messages.id, logged.message_id));
    expect(stored?.sentBy).toEqual(operatorActor);
  });
});

describe('message.log reply_to', () => {
  it('stores the answered message on the logged message meta', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    const logged = await executeCommand(db, 'message.log', {
      lead_id: leadId,
      direction: 'inbound',
      channel: 'email',
      body: 'Confirmo',
      occurred_at: OCCURRED_AT,
      reply_to: { text: 'Le confirmamos la cita' },
    }, context(accountA, operatorActor)) as { message_id: string };

    const [row] = await db.select({ meta: messages.meta }).from(messages).where(eq(messages.id, logged.message_id));
    expect(row?.meta).toEqual({ reply_to: { text: 'Le confirmamos la cita' } });
  });
});
