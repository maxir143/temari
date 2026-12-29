import { desc, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  accountA,
  accountB,
  apiKeyActor,
  assistantActor,
  context,
  email,
  freshDb,
  phone,
  seedLead,
  userActor,
} from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { conversations, leads, messages, outbox } from '../db/schema.ts';
import { newId } from '../ids.ts';
import { executeCommand, type CommandContext, type Tx } from '../pipeline.ts';
import { messageDeliveryHandler } from './message-delivery.ts';

async function stored(db: Db, messageId: string) {
  const [row] = await db.select().from(messages).where(eq(messages.id, messageId));
  return row;
}

async function leadStage(db: Db, leadId: string): Promise<string | undefined> {
  const [row] = await db.select({ stage: leads.stage }).from(leads).where(eq(leads.id, leadId));
  return row?.stage;
}

async function eventTypes(db: Db): Promise<string[]> {
  const rows = await db.select({ type: outbox.type }).from(outbox);
  return rows.map((row) => row.type);
}

const delivery = (db: Db, input: {
  message_id: string;
  status: 'sent' | 'delivered' | 'read' | 'failed';
  ref_source?: string;
  ref_id?: string;
  error?: string;
}) => executeCommand(db, 'message.delivery', input, context(accountA, apiKeyActor));

/**
 * Records the table and lock strength of every locked select, so the lead-first order can
 * be checked without a real race. The handler issues three selects: the join, the lead, the message.
 */
function stubLockTx() {
  const messageId = '018f0000-0000-7000-8000-0000000000c8';  const locks: Array<{ table: unknown; strength: unknown }> = [];
  const resultRows = [
    [{ leadId: messageId }],
    // Already contacted, so the receipt moves no stage and no extra query runs.
    [{ stage: 'contacted' }],
    [{
      id: messageId,
      status: 'queued',
      channel: 'chat',
      service: null,
      direction: 'outbound',
      conversationId: '018f0000-0000-7000-8000-0000000000c9',
      meta: {},
    }],
  ];
  let selects = 0;
  const select = () => {
    const index = selects++;
    let table: unknown;
    const query = {
      from: (source: unknown) => {
        table = source;
        return query;
      },
      innerJoin: () => query,
      where: () => query,
      limit: () => query,
      for: (strength: unknown) => {
        locks.push({ table, strength });
        return query;
      },
      then: (resolve: (value: unknown) => unknown) =>
        Promise.resolve(resultRows[index]).then(resolve),
    };
    return query;
  };
  const update = { set: () => update, where: () => Promise.resolve() };
  return { tx: { select, update: () => update } as unknown as Tx, locks, messageId };
}

describe('message.reply on a channel session', () => {
  it('queues an external reply and asks the host to deliver it on that channel', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await executeCommand(
      db,
      'message.receive',
      {
        lead_id: leadId,
        body: 'Hola',
        channel: 'chat', service: 'whatsapp',
        lead_address: phone,
        transport_ref: 'wa_thread_1',
      },
      context(accountA, userActor),
    );

    const reply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Te escribo por WhatsApp' },
      context(accountA, userActor),
    ) as { message_id: string };

    expect(await stored(db, reply.message_id)).toMatchObject({
      channel: 'chat', service: 'whatsapp',
      status: 'queued',
    });
    expect(await eventTypes(db)).not.toContain('temari.message.sent.v1');
    const rows = await db.select().from(outbox);
    const requested = rows.filter((row) => row.type === 'temari.message.delivery_requested.v1');
    expect(requested).toHaveLength(1);
    expect(requested[0]?.lane).toBeNull();
    expect(requested[0]?.envelope.data).toMatchObject({
      message_id: reply.message_id,
      channel: 'chat', service: 'whatsapp',
      body: 'Te escribo por WhatsApp',
      address: phone,
      transport_ref: 'wa_thread_1',
    });
  });

  it('queues an internal reply, leaves the stage and asks the host to deliver it', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Hola', channel: 'chat' },
      context(accountA, userActor),
    );

    const reply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Nota interna' },
      context(accountA, userActor),
    ) as { message_id: string; conversation_id: string };

    expect(await stored(db, reply.message_id)).toMatchObject({ channel: 'chat', status: 'queued' });
    expect(await leadStage(db, leadId)).toBe('new');
    expect(await eventTypes(db)).not.toContain('temari.message.sent.v1');
    const requested = await db.select().from(outbox)
      .where(eq(outbox.type, 'temari.message.delivery_requested.v1'));
    expect(requested).toHaveLength(1);
    expect(requested[0]).toMatchObject({ subject: `lead/${leadId}` });
    expect(requested[0]?.envelope.data).toEqual({
      lead_id: leadId,
      conversation_id: reply.conversation_id,
      message_id: reply.message_id,
      channel: 'chat',
      service: null,
      body: 'Nota interna',
      ref_source: null,
      ref_id: null,
      address: null,
      transport_ref: null,
      attachments: [],
      category: null,
      activity_id: null,
      reply_to: null,
    });
  });

  it('stores the category our code sets for an assistant reply and null for a human send', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Hola', channel: 'chat' },
      context(accountA, userActor),
    );

    const assistantReply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Respuesta del asistente' },
      context(accountA, assistantActor),
    ) as { message_id: string };
    expect(await stored(db, assistantReply.message_id)).toMatchObject({ category: 'reply' });
    const assistantEvent = (await db.select().from(outbox))
      .filter((row) => row.type === 'temari.message.delivery_requested.v1')
      .find((row) => (row.envelope.data as { message_id: string }).message_id === assistantReply.message_id);
    expect(assistantEvent?.envelope.data).toMatchObject({
      category: 'reply',
      activity_id: null,
    });

    const humanReply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Respuesta humana' },
      context(accountA, userActor),
    ) as { message_id: string };
    expect(await stored(db, humanReply.message_id)).toMatchObject({ category: null });
    const humanEvent = (await db.select().from(outbox))
      .filter((row) => row.type === 'temari.message.delivery_requested.v1')
      .find((row) => (row.envelope.data as { message_id: string }).message_id === humanReply.message_id);
    expect(humanEvent?.envelope.data).toMatchObject({
      category: null,
      activity_id: null,
    });
  });

  it('ignores automation from a non-assistant caller such as an api_key', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const apiCtx: CommandContext = {
      ...context(accountA, apiKeyActor),
      automation: { category: 'first_contact', activityId: newId() },
    };

    const reply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Respuesta de la API' },
      apiCtx,
    ) as { message_id: string };

    expect(await stored(db, reply.message_id)).toMatchObject({ category: null });
    const requested = (await db.select().from(outbox))
      .filter((row) => row.type === 'temari.message.delivery_requested.v1');
    expect(requested).toHaveLength(1);
    expect(requested[0]?.envelope.data).toMatchObject({
      message_id: reply.message_id,
      category: null,
      activity_id: null,
    });
  });

  it('stores offered_times next to reply_to_message_id on an assistant reply', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const inbound = await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Hola', channel: 'chat' },
      context(accountA, userActor),
    ) as { message_id: string };
    const offeredTimes = ['2026-12-28T17:00:00-06:00', '2026-12-28T18:30:00Z'];

    const reply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: '¿Te viene bien?', reply_to_message_id: inbound.message_id },
      {
        ...context(accountA, assistantActor),
        automation: { category: 'reply', offeredTimes },
      },
    ) as { message_id: string };

    expect((await stored(db, reply.message_id))?.meta).toEqual({
      reply_to_message_id: inbound.message_id,
      offered_times: offeredTimes,
    });
    await delivery(db, { message_id: reply.message_id, status: 'sent' });
    const sent = await db.select().from(outbox).where(eq(outbox.type, 'temari.message.sent.v1'));
    expect(sent[0]?.envelope.data).not.toHaveProperty('offered_times');
  });

  it('ignores offeredTimes on a human reply', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    const reply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Respuesta humana' },
      {
        ...context(accountA, userActor),
        automation: { category: 'reply', offeredTimes: ['2026-12-28T17:00:00-06:00'] },
      },
    ) as { message_id: string };

    expect((await stored(db, reply.message_id))?.meta).toEqual({});
  });

  it('does not write offered_times on an assistant reply with no offered times', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    const reply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Respuesta del asistente' },
      {
        ...context(accountA, assistantActor),
        automation: { category: 'reply', offeredTimes: [] },
      },
    ) as { message_id: string };

    expect((await stored(db, reply.message_id))?.meta).toEqual({});
  });

  it('carries the stored category on sent and failed receipts', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const automatedCtx: CommandContext = {
      ...context(accountA, assistantActor),
      automation: { category: 'first_contact', activityId: newId() },
    };
    const sentReply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Primer contacto' },
      automatedCtx,
    ) as { message_id: string };
    await delivery(db, { message_id: sentReply.message_id, status: 'sent' });
    const sent = await db.select().from(outbox).where(eq(outbox.type, 'temari.message.sent.v1'));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.envelope.data).toMatchObject({
      message_id: sentReply.message_id,
      category: 'first_contact',
    });

    const failedReply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Otro mensaje' },
      automatedCtx,
    ) as { message_id: string };
    await delivery(db, { message_id: failedReply.message_id, status: 'failed', error: 'host rejected' });
    const failed = await db.select().from(outbox).where(eq(outbox.type, 'temari.message.failed.v1'));
    expect(failed).toHaveLength(1);
    expect(failed[0]?.envelope.data).toMatchObject({
      message_id: failedReply.message_id,
      category: 'first_contact',
    });
  });

  it('carries a file media link on the delivery request and stores an empty body', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const attachments = [{
      type: 'file' as const,
      url: 'https://files.example.com/ficha.pdf',
      text: 'Ficha del departamento en PDF',
      metadata: { name: 'Ficha.pdf', mime: 'application/pdf' },
    }];

    const reply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, attachments },
      context(accountA, userActor),
    ) as { message_id: string };

    expect(await stored(db, reply.message_id)).toMatchObject({
      body: '',
      attachments,
      status: 'queued',
    });
    const requested = await db
      .select()
      .from(outbox)
      .where(eq(outbox.type, 'temari.message.delivery_requested.v1'));
    expect(requested).toHaveLength(1);
    expect(requested[0]?.envelope.data).toMatchObject({
      message_id: reply.message_id,
      attachments,
    });
  });

  it('starts an internal reply with no ref and emits null refs', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await executeCommand(
      db,
      'message.receive',
      {
        lead_id: leadId,
        body: 'Hola',
        channel: 'chat',
        ref_source: 'marketplace',
        ref_id: 'm-1',
      },
      context(accountA, userActor),
    );

    const reply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Te atiendo por aquí' },
      context(accountA, userActor),
    ) as { message_id: string };

    expect(await stored(db, reply.message_id)).toMatchObject({
      refSource: null,
      refId: null,
      meta: {},
    });
    const requested = await db.select().from(outbox)
      .where(eq(outbox.type, 'temari.message.delivery_requested.v1'));
    expect(requested).toHaveLength(1);
    expect(requested[0]?.envelope.data).toMatchObject({
      message_id: reply.message_id,
      channel: 'chat',
      body: 'Te atiendo por aquí',
      ref_source: null,
      ref_id: null,
      address: null,
      transport_ref: null,
    });
  });

  it('captures the route of the channel the reply goes out on', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    await executeCommand(
      db,
      'message.receive',
      {
        lead_id: leadId,
        body: 'Hola',
        channel: 'chat', service: 'whatsapp',
        lead_address: phone,
        transport_ref: 'wa_thread_1',
      },
      context(accountA, userActor),
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    await executeCommand(
      db,
      'message.receive',
      {
        lead_id: leadId,
        body: 'Hola por correo',
        channel: 'email',
        lead_address: email,
        transport_ref: 'mail_thread_1',
      },
      context(accountA, userActor),
    );

    const reply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Te contesto por correo' },
      context(accountA, userActor),
    ) as { message_id: string };

    // The mixed-channel lead: the email reply must not carry the whatsapp route.
    const requested = (await db.select().from(outbox))
      .find((row) => row.type === 'temari.message.delivery_requested.v1');
    expect(requested?.lane).toBeNull();
    expect(requested?.envelope.data).toMatchObject({
      message_id: reply.message_id,
      channel: 'email',
      address: email,
      transport_ref: 'mail_thread_1',
    });
  });

  it('routes each reply to the pair of the last inbound with its own address', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await executeCommand(
      db,
      'message.receive',
      {
        lead_id: leadId,
        body: 'Hola por whatsapp',
        channel: 'chat',
        service: 'whatsapp',
        lead_address: phone,
      },
      context(accountA, userActor),
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    await executeCommand(
      db,
      'message.receive',
      {
        lead_id: leadId,
        body: 'Hola por instagram',
        channel: 'chat',
        service: 'instagram',
        lead_address: '@ana_ig',
      },
      context(accountA, userActor),
    );

    const instagramReply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Te respondo por instagram' },
      context(accountA, userActor),
    ) as { message_id: string };
    const instagramRequested = (await db.select().from(outbox))
      .find((row) => row.type === 'temari.message.delivery_requested.v1'
        && (row.envelope.data as { message_id: string }).message_id === instagramReply.message_id);
    expect(instagramRequested?.envelope.data).toMatchObject({
      channel: 'chat',
      service: 'instagram',
      address: '@ana_ig',
    });

    await new Promise((resolve) => setTimeout(resolve, 5));
    await executeCommand(
      db,
      'message.receive',
      {
        lead_id: leadId,
        body: 'Otra vez por whatsapp',
        channel: 'chat',
        service: 'whatsapp',
        lead_address: phone,
      },
      context(accountA, userActor),
    );
    const whatsappReply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Te respondo por whatsapp' },
      context(accountA, userActor),
    ) as { message_id: string };
    const whatsappRequested = (await db.select().from(outbox))
      .find((row) => row.type === 'temari.message.delivery_requested.v1'
        && (row.envelope.data as { message_id: string }).message_id === whatsappReply.message_id);
    expect(whatsappRequested?.envelope.data).toMatchObject({
      channel: 'chat',
      service: 'whatsapp',
      address: phone,
    });
  });

  it('does not borrow another pair address for chat without a service', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await executeCommand(
      db,
      'message.receive',
      {
        lead_id: leadId,
        body: 'Hola por whatsapp',
        channel: 'chat',
        service: 'whatsapp',
        lead_address: phone,
        transport_ref: 'wa_thread_1',
      },
      context(accountA, userActor),
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Hola por chat', channel: 'chat' },
      context(accountA, userActor),
    );

    const reply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Te contesto por chat' },
      context(accountA, userActor),
    ) as { message_id: string };
    const requested = (await db.select().from(outbox))
      .find((row) => row.type === 'temari.message.delivery_requested.v1'
        && (row.envelope.data as { message_id: string }).message_id === reply.message_id);
    expect(requested?.envelope.data).toMatchObject({
      channel: 'chat',
      service: null,
      address: null,
      transport_ref: null,
    });
  });

  it('stores a chat address without a service and returns it on the reply', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const received = await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Hola por chat', channel: 'chat', lead_address: 'chat-ana-1' },
      context(accountA, userActor),
    ) as { conversation_id: string };
    const [session] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, received.conversation_id));
    expect(session?.meta.transport?.['chat:']).toEqual({
      address: 'chat-ana-1',
      transport_ref: null,
    });

    const reply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Te contesto por chat' },
      context(accountA, userActor),
    ) as { message_id: string };
    const requested = (await db.select().from(outbox))
      .find((row) => row.type === 'temari.message.delivery_requested.v1'
        && (row.envelope.data as { message_id: string }).message_id === reply.message_id);
    expect(requested?.envelope.data).toMatchObject({
      channel: 'chat',
      service: null,
      address: 'chat-ana-1',
      transport_ref: null,
    });
  });

  it('does not take the session service when an explicit channel differs with no inbound yet', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Correo inicial', channel: 'email', service: 'mailgun' },
      context(accountA, userActor),
    );

    const reply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Ahora por chat', channel: 'chat' },
      context(accountA, userActor),
    ) as { message_id: string };

    expect(await stored(db, reply.message_id)).toMatchObject({
      channel: 'chat',
      service: null,
    });
    const requested = (await db.select().from(outbox))
      .find((row) => row.type === 'temari.message.delivery_requested.v1'
        && (row.envelope.data as { message_id: string }).message_id === reply.message_id);
    expect(requested?.envelope.data).toMatchObject({
      channel: 'chat',
      service: null,
      address: null,
      transport_ref: null,
    });
  });

  it('carries an unknown but valid service through receive, reply and delivery', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await executeCommand(
      db,
      'message.receive',
      {
        lead_id: leadId,
        body: 'Hola desde el widget',
        channel: 'chat',
        service: 'web-widget',
        lead_address: 'widget-session-9',
        transport_ref: 'widget-thread-1',
      },
      context(accountA, userActor),
    );

    const reply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Te contesto por el widget' },
      context(accountA, userActor),
    ) as { message_id: string };
    const requested = (await db.select().from(outbox))
      .find((row) => row.type === 'temari.message.delivery_requested.v1'
        && (row.envelope.data as { message_id: string }).message_id === reply.message_id);
    expect(requested?.envelope.data).toMatchObject({
      channel: 'chat',
      service: 'web-widget',
      address: 'widget-session-9',
      transport_ref: 'widget-thread-1',
    });

    await delivery(db, { message_id: reply.message_id, status: 'sent' });
    const sent = (await db.select().from(outbox))
      .find((row) => row.type === 'temari.message.sent.v1'
        && (row.envelope.data as { message_id: string }).message_id === reply.message_id);
    expect(sent?.envelope.data).toMatchObject({
      channel: 'chat',
      service: 'web-widget',
      status: 'sent',
    });
  });

  it('returns a chat address exactly as sent, whether it looks like a phone or an id', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const rawPhone = '+52 55 1234 5678';

    await executeCommand(
      db,
      'message.receive',
      {
        lead_id: leadId,
        body: 'Hola por whatsapp',
        channel: 'chat',
        service: 'whatsapp',
        lead_address: rawPhone,
      },
      context(accountA, userActor),
    );
    const phoneReply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Te contesto' },
      context(accountA, userActor),
    ) as { message_id: string };
    const phoneRequested = (await db.select().from(outbox))
      .find((row) => row.type === 'temari.message.delivery_requested.v1'
        && (row.envelope.data as { message_id: string }).message_id === phoneReply.message_id);
    expect(phoneRequested?.envelope.data).toMatchObject({ address: rawPhone });

    await new Promise((resolve) => setTimeout(resolve, 5));
    const rawId = 'IG-User_123';
    await executeCommand(
      db,
      'message.receive',
      {
        lead_id: leadId,
        body: 'Hola por instagram',
        channel: 'chat',
        service: 'instagram',
        lead_address: rawId,
      },
      context(accountA, userActor),
    );
    const idReply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Te contesto también' },
      context(accountA, userActor),
    ) as { message_id: string };
    const idRequested = (await db.select().from(outbox))
      .find((row) => row.type === 'temari.message.delivery_requested.v1'
        && (row.envelope.data as { message_id: string }).message_id === idReply.message_id);
    expect(idRequested?.envelope.data).toMatchObject({ address: rawId });
  });

});

describe('message.reply voice', () => {
  it('defaults to voice after a voice inbound', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await executeCommand(
      db,
      'message.receive',
      {
        lead_id: leadId,
        body: 'Hola, llamé para preguntar',
        channel: 'voice',
        lead_address: phone,
        transport_ref: 'call_thread_1',
      },
      context(accountA, userActor),
    );

    const reply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Te devuelvo la llamada' },
      context(accountA, userActor),
    ) as { message_id: string };

    expect(await stored(db, reply.message_id)).toMatchObject({
      channel: 'voice',
      status: 'queued',
    });
    const requested = (await db.select().from(outbox))
      .find((row) => row.type === 'temari.message.delivery_requested.v1');
    expect(requested?.envelope.data).toMatchObject({
      message_id: reply.message_id,
      channel: 'voice',
      address: phone,
      transport_ref: 'call_thread_1',
    });
  });
});

describe('message.reply send window', () => {
  it('withholds an assistant reply past reply_until, emits message.withheld and stores no message', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const replyUntil = new Date(Date.now() - 60_000).toISOString();
    const received = await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Hola', reply_until: replyUntil },
      context(accountA, userActor),
    ) as { conversation_id: string };

    const reply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Te atiendo por aquí' },
      context(accountA, assistantActor),
    );

    expect(reply).toEqual({ conversation_id: received.conversation_id, withheld: true });
    const outbound = (await db.select().from(messages))
      .filter((message) => message.direction === 'outbound');
    expect(outbound).toEqual([]);
    const withheld = await db.select().from(outbox).where(eq(outbox.type, 'temari.message.withheld.v1'));
    expect(withheld).toHaveLength(1);
    expect(withheld[0]).toMatchObject({ subject: `lead/${leadId}` });
    expect(withheld[0]?.envelope.data).toEqual({
      lead_id: leadId,
      reason: 'window_closed',
      reply_until: replyUntil,
      body: 'Te atiendo por aquí',
      attachments: [],
      channel: 'chat',
      service: null,
      category: 'reply',
      activity_id: null,
      ref_source: null,
      ref_id: null,
    });
  });

  it('withholds an assistant reply with media links and carries them in the event', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const replyUntil = new Date(Date.now() - 60_000).toISOString();
    const received = await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Hola', reply_until: replyUntil },
      context(accountA, userActor),
    ) as { conversation_id: string };

    const reply = await executeCommand(
      db,
      'message.reply',
      {
        lead_id: leadId,
        body: 'Te comparto la foto',
        attachments: [{
          type: 'image',
          url: 'https://files.example.com/fachada.jpg',
          text: 'Fachada',
        }],
      },
      context(accountA, assistantActor),
    );

    expect(reply).toEqual({ conversation_id: received.conversation_id, withheld: true });
    const outbound = (await db.select().from(messages))
      .filter((message) => message.direction === 'outbound');
    expect(outbound).toEqual([]);
    const withheld = await db.select().from(outbox).where(eq(outbox.type, 'temari.message.withheld.v1'));
    expect(withheld).toHaveLength(1);
    expect(withheld[0]?.envelope.data).toEqual({
      lead_id: leadId,
      reason: 'window_closed',
      reply_until: replyUntil,
      body: 'Te comparto la foto',
      attachments: [{
        type: 'image',
        url: 'https://files.example.com/fachada.jpg',
        text: 'Fachada',
      }],
      channel: 'chat',
      service: null,
      category: 'reply',
      activity_id: null,
      ref_source: null,
      ref_id: null,
    });
  });

  it('sends an assistant reply while reply_until is in the future', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const replyUntil = new Date(Date.now() + 3_600_000).toISOString();
    const received = await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Hola', reply_until: replyUntil },
      context(accountA, userActor),
    ) as { conversation_id: string };

    const reply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Te atiendo por aquí' },
      context(accountA, assistantActor),
    ) as { conversation_id: string; message_id?: string };

    expect(reply.conversation_id).toBe(received.conversation_id);
    expect(reply.message_id).toBeDefined();
    expect((await stored(db, reply.message_id!))?.direction).toBe('outbound');
    expect(await eventTypes(db)).not.toContain('temari.message.withheld.v1');
  });

  it('sends an assistant reply when reply_until is null', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    const reply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Te atiendo por aquí' },
      context(accountA, assistantActor),
    ) as { message_id?: string };

    expect(reply.message_id).toBeDefined();
    expect((await stored(db, reply.message_id!))?.direction).toBe('outbound');
    expect(await eventTypes(db)).not.toContain('temari.message.withheld.v1');
  });

  it('never gates a human reply past reply_until', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const replyUntil = new Date(Date.now() - 60_000).toISOString();
    await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Hola', reply_until: replyUntil },
      context(accountA, userActor),
    );

    const reply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Te atiendo yo' },
      context(accountA, userActor),
    ) as { message_id?: string };

    expect(reply.message_id).toBeDefined();
    expect((await stored(db, reply.message_id!))?.direction).toBe('outbound');
    expect(await eventTypes(db)).not.toContain('temari.message.withheld.v1');
  });

  it('refuses an opted-out lead past reply_until with opt-out first and emits no withheld event', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const replyUntil = new Date(Date.now() - 60_000).toISOString();
    await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Hola', reply_until: replyUntil },
      context(accountA, userActor),
    );
    await executeCommand(
      db,
      'lead.opt_out',
      { lead_id: leadId },
      context(accountA, userActor),
    );

    await expect(executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Te atiendo por aquí' },
      context(accountA, assistantActor),
    )).rejects.toMatchObject({ code: 'forbidden', message: 'lead opted out' });

    const outbound = (await db.select().from(messages))
      .filter((message) => message.direction === 'outbound');
    expect(outbound).toEqual([]);
    expect(await eventTypes(db)).not.toContain('temari.message.withheld.v1');
  });
});

describe('message.delivery', () => {
  async function queuedReply(db: Db) {
    const { leadId } = await seedLead(db);
    await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Hola', channel: 'chat', service: 'whatsapp', lead_address: phone },
      context(accountA, userActor),
    );
    const reply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Hola de vuelta' },
      context(accountA, userActor),
    ) as { message_id: string };
    return { ...reply, leadId };
  }

  it('advances a queued message on a sent receipt and emits the event', async () => {
    const db = await freshDb();
    const reply = await queuedReply(db);

    const result = await delivery(db, {
      message_id: reply.message_id,
      status: 'sent',
      ref_source: 'whatsapp',
      ref_id: 'test-whatsapp-1',
    });

    expect(result).toEqual({ message_id: reply.message_id, status: 'sent' });
    expect(await stored(db, reply.message_id)).toMatchObject({
      status: 'sent',
      refSource: 'whatsapp',
      refId: 'test-whatsapp-1',
    });
    const sent = await db.select().from(outbox).where(eq(outbox.type, 'temari.message.sent.v1'));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.envelope.data).toMatchObject({
      message_id: reply.message_id,
      status: 'sent',
      ref_source: 'whatsapp',
      ref_id: 'test-whatsapp-1',
    });
    expect(sent[0]?.envelope.data).not.toHaveProperty('body');

    await delivery(db, { message_id: reply.message_id, status: 'delivered' });
    expect(await stored(db, reply.message_id)).toMatchObject({
      status: 'delivered',
      refSource: 'whatsapp',
      refId: 'test-whatsapp-1',
    });
    expect(await eventTypes(db)).toContain('temari.message.sent.v1');
  });

  it('fails a message from any status', async () => {
    const db = await freshDb();
    const reply = await queuedReply(db);
    await delivery(db, { message_id: reply.message_id, status: 'sent' });
    await delivery(db, { message_id: reply.message_id, status: 'delivered' });
    await delivery(db, { message_id: reply.message_id, status: 'read' });

    await delivery(db, {
      message_id: reply.message_id,
      status: 'failed',
      error: 'provider rejected',
    });

    expect(await stored(db, reply.message_id)).toMatchObject({
      status: 'failed',
      error: 'provider rejected',
    });
    const failed = await db.select().from(outbox).where(eq(outbox.type, 'temari.message.failed.v1'));
    expect(failed).toHaveLength(1);
    expect(failed[0]?.envelope.data).toMatchObject({
      message_id: reply.message_id,
      error: 'provider rejected',
    });
  });

  it('refuses a backward step', async () => {
    const db = await freshDb();
    const reply = await queuedReply(db);
    await delivery(db, { message_id: reply.message_id, status: 'sent' });
    await delivery(db, { message_id: reply.message_id, status: 'delivered' });

    await expect(delivery(db, { message_id: reply.message_id, status: 'sent' }))
      .rejects.toMatchObject({ code: 'invalid_input' });
    expect(await stored(db, reply.message_id)).toMatchObject({ status: 'delivered' });
  });

  it('refuses to resurrect a failed message', async () => {
    const db = await freshDb();
    const reply = await queuedReply(db);
    await delivery(db, { message_id: reply.message_id, status: 'failed', error: 'provider rejected' });

    await expect(delivery(db, { message_id: reply.message_id, status: 'sent' }))
      .rejects.toMatchObject({ code: 'invalid_input', message: 'cannot move failed to sent' });
    expect(await stored(db, reply.message_id)).toMatchObject({ status: 'failed' });
  });

  it('keeps the lead at new until an external reply is actually sent', async () => {
    const db = await freshDb();
    const reply = await queuedReply(db);

    // Queued is not delivered: the funnel must not claim a contact that never happened.
    expect(await leadStage(db, reply.leadId)).toBe('new');

    await delivery(db, { message_id: reply.message_id, status: 'sent' });
    expect(await leadStage(db, reply.leadId)).toBe('contacted');
  });

  it('moves a new lead to contacted when a receipt confirms an internal reply', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Hola', channel: 'chat' },
      context(accountA, userActor),
    );
    const reply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Nota interna' },
      context(accountA, userActor),
    ) as { message_id: string };
    expect(await leadStage(db, leadId)).toBe('new');

    await delivery(db, { message_id: reply.message_id, status: 'sent' });

    expect(await stored(db, reply.message_id)).toMatchObject({ status: 'sent' });
    expect(await leadStage(db, leadId)).toBe('contacted');
    expect(await eventTypes(db)).toContain('temari.message.sent.v1');
  });

  it('leaves the lead stage alone when the delivery fails', async () => {
    const db = await freshDb();
    const reply = await queuedReply(db);

    await delivery(db, { message_id: reply.message_id, status: 'failed', error: 'provider rejected' });

    expect(await leadStage(db, reply.leadId)).toBe('new');
    expect(await eventTypes(db)).not.toContain('temari.lead.stage_changed.v1');
  });

  it('clears a stored error once the message reaches the lead', async () => {
    const db = await freshDb();
    const reply = await queuedReply(db);
    // Fixture: an old reason left on the row must not survive a successful send.
    await db.update(messages).set({ error: 'stale provider reason' })
      .where(eq(messages.id, reply.message_id));

    await delivery(db, { message_id: reply.message_id, status: 'sent' });

    expect(await stored(db, reply.message_id)).toMatchObject({ status: 'sent', error: null });
  });
});

describe('message.delivery after an opt-out committed', () => {
  // Regression: this handler locked the message before the lead, the reverse of
  // `lead.opt_out`, so a lead with a queued outbound could deadlock the two (40P01).
  it('refuses a late receipt for a message the opt-out already failed', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Hola', channel: 'chat', service: 'whatsapp', lead_address: phone },
      context(accountA, userActor),
    );
    const reply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Te llamo en un momento' },
      context(accountA, userActor),
    ) as { message_id: string };
    expect((await stored(db, reply.message_id))?.status).toBe('queued');

    await executeCommand(db, 'lead.opt_out', { lead_id: leadId }, context(accountA, userActor));
    expect(await stored(db, reply.message_id)).toMatchObject({
      status: 'failed',
      error: 'lead opted out',
    });

    await expect(delivery(db, { message_id: reply.message_id, status: 'sent' }))
      .rejects.toMatchObject({ code: 'invalid_input', message: 'cannot move failed to sent' });
    expect((await stored(db, reply.message_id))?.status).toBe('failed');
  });

  // Regression: pinning the order, not just the refusal. Reverting to a message-first lock
  // would still pass the receipt test above, yet deadlock against `lead.opt_out` (40P01).
  it('locks the lead before the message', async () => {
    const { tx, locks, messageId } = stubLockTx();

    await messageDeliveryHandler(
      tx,
      { message_id: messageId, status: 'sent' },
      context(accountA, apiKeyActor),
    );

    expect(locks.map((lock) => lock.table)).toEqual([leads, messages]);
    expect(locks.map((lock) => lock.strength)).toEqual(['update', 'update']);
  });
});

describe('message.delivery by a host api key', () => {
  async function queuedWhatsappReply(db: Db) {
    const { leadId } = await seedLead(db);
    await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Hola', channel: 'chat', service: 'whatsapp', lead_address: phone },
      context(accountA, userActor),
    );
    const reply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Hola de vuelta' },
      context(accountA, userActor),
    ) as { message_id: string };
    return { ...reply, leadId };
  }

  it('accepts delivered, read and failed on an internal outbound', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Hola', channel: 'chat' },
      context(accountA, userActor),
    );
    const [session] = await db.select().from(conversations).where(eq(conversations.leadId, leadId));
    const messageId = newId();
    await db.insert(messages).values({
      id: messageId,
      accountId: accountA,
      conversationId: session!.id,
      direction: 'outbound',
      channel: 'chat',
      body: 'Respuesta',
      status: 'sent',
      refSource: 'marketplace',
      refId: 'm-1',
      sentBy: apiKeyActor,
    });
    const hostCtx = context(accountA, apiKeyActor);

    await expect(executeCommand(
      db,
      'message.delivery',
      { message_id: messageId, status: 'delivered' },
      hostCtx,
    )).resolves.toEqual({ message_id: messageId, status: 'delivered' });
    const sent = await db.select().from(outbox).where(eq(outbox.type, 'temari.message.sent.v1'));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.envelope.data).toMatchObject({
      message_id: messageId,
      channel: 'chat',
      status: 'delivered',
      ref_source: 'marketplace',
      ref_id: 'm-1',
    });
    expect(sent[0]?.envelope.data).not.toHaveProperty('body');
    expect(await leadStage(db, leadId)).toBe('contacted');

    await expect(executeCommand(
      db,
      'message.delivery',
      { message_id: messageId, status: 'read' },
      hostCtx,
    )).resolves.toEqual({ message_id: messageId, status: 'read' });
    await expect(executeCommand(
      db,
      'message.delivery',
      { message_id: messageId, status: 'failed', error: 'host rejected' },
      hostCtx,
    )).resolves.toEqual({ message_id: messageId, status: 'failed' });
    expect(await leadStage(db, leadId)).toBe('contacted');
  });

  it('confirms an internal reply sent by a host key, moves the stage and is idempotent', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Hola', channel: 'chat' },
      context(accountA, userActor),
    );
    const reply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Respuesta' },
      context(accountA, userActor),
    ) as { message_id: string };
    const hostCtx = context(accountA, apiKeyActor);
    expect(await stored(db, reply.message_id)).toMatchObject({ status: 'queued' });
    expect(await leadStage(db, leadId)).toBe('new');

    await expect(executeCommand(
      db,
      'message.delivery',
      { message_id: reply.message_id, status: 'sent' },
      hostCtx,
    )).resolves.toEqual({ message_id: reply.message_id, status: 'sent' });
    expect(await stored(db, reply.message_id)).toMatchObject({ status: 'sent' });
    expect(await leadStage(db, leadId)).toBe('contacted');
    expect(await db.select().from(outbox).where(eq(outbox.type, 'temari.message.sent.v1')))
      .toHaveLength(1);

    await expect(executeCommand(
      db,
      'message.delivery',
      { message_id: reply.message_id, status: 'sent' },
      hostCtx,
    )).resolves.toEqual({ message_id: reply.message_id, status: 'sent' });
    expect(await db.select().from(outbox).where(eq(outbox.type, 'temari.message.sent.v1')))
      .toHaveLength(1);
    expect(await leadStage(db, leadId)).toBe('contacted');
  });

  it('fails an internal reply and leaves the lead stage alone', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Hola', channel: 'chat' },
      context(accountA, userActor),
    );
    const reply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Respuesta' },
      context(accountA, userActor),
    ) as { message_id: string };

    await expect(executeCommand(
      db,
      'message.delivery',
      { message_id: reply.message_id, status: 'failed', error: 'host rejected' },
      context(accountA, apiKeyActor),
    )).resolves.toEqual({ message_id: reply.message_id, status: 'failed' });
    expect(await stored(db, reply.message_id)).toMatchObject({
      status: 'failed',
      error: 'host rejected',
    });
    expect(await leadStage(db, leadId)).toBe('new');
    const failed = await db.select().from(outbox).where(eq(outbox.type, 'temari.message.failed.v1'));
    expect(failed).toHaveLength(1);
    expect(failed[0]?.envelope.data).toMatchObject({
      message_id: reply.message_id,
      channel: 'chat',
      error: 'host rejected',
    });
  });

  it('rejects a receipt for another account\'s internal message', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Hola', channel: 'chat' },
      context(accountA, userActor),
    );
    const reply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Respuesta' },
      context(accountA, userActor),
    ) as { message_id: string };

    await expect(executeCommand(
      db,
      'message.delivery',
      { message_id: reply.message_id, status: 'sent' },
      context(accountB, apiKeyActor),
    )).rejects.toMatchObject({ code: 'invalid_input', message: 'message not found' });
    await expect(executeCommand(
      db,
      'message.delivery',
      { message_id: newId(), status: 'sent' },
      context(accountA, apiKeyActor),
    )).rejects.toMatchObject({ code: 'invalid_input', message: 'message not found' });
    expect(await stored(db, reply.message_id)).toMatchObject({ status: 'queued' });
  });

  it('accepts a host receipt on a transport-channel outbound and moves the lead to contacted', async () => {
    const db = await freshDb();
    const reply = await queuedWhatsappReply(db);

    await expect(executeCommand(
      db,
      'message.delivery',
      { message_id: reply.message_id, status: 'sent' },
      context(accountA, apiKeyActor),
    )).resolves.toEqual({ message_id: reply.message_id, status: 'sent' });
    expect(await stored(db, reply.message_id)).toMatchObject({ status: 'sent' });
    expect(await db.select().from(outbox).where(eq(outbox.type, 'temari.message.sent.v1')))
      .toHaveLength(1);
    expect(await leadStage(db, reply.leadId)).toBe('contacted');
  });

  it('refuses a host key without leads:write', async () => {
    const db = await freshDb();
    const reply = await queuedWhatsappReply(db);
    const limitedCtx: CommandContext = {
      ...context(accountA, apiKeyActor),
      scopes: ['leads:read'],
    };

    await expect(executeCommand(
      db,
      'message.delivery',
      { message_id: reply.message_id, status: 'delivered' },
      limitedCtx,
    )).rejects.toMatchObject({ code: 'forbidden' });
  });

});

describe('message.delivery receipts: refs and read', () => {
  it('stores a ref that a repeated status brings, with no event', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const reply = await executeCommand(db, 'message.reply', { lead_id: leadId, body: 'Hola' }, context(accountA, userActor)) as { message_id: string };
    await delivery(db, { message_id: reply.message_id, status: 'sent' });

    await delivery(db, { message_id: reply.message_id, status: 'sent', ref_source: 'wa', ref_id: 'out-1' });

    const row = await stored(db, reply.message_id);
    expect(row?.refSource).toBe('wa');
    expect(row?.refId).toBe('out-1');
    expect((await eventTypes(db)).filter((type) => type === 'temari.message.sent.v1')).toHaveLength(1);
  });

  it('moves a new lead to contacted on the first read receipt and emits no sent event', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const reply = await executeCommand(db, 'message.reply', { lead_id: leadId, body: 'Hola' }, context(accountA, userActor)) as { message_id: string };
    expect(await leadStage(db, leadId)).toBe('new');

    await delivery(db, { message_id: reply.message_id, status: 'read' });

    expect(await leadStage(db, leadId)).toBe('contacted');
    expect(await eventTypes(db)).not.toContain('temari.message.sent.v1');
  });

  it('puts the answered message on delivery_requested as reply_to', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const inbound = await executeCommand(db, 'message.receive', {
      lead_id: leadId, body: 'Cuánto cuesta?', channel: 'chat', ref_source: 'wa', ref_id: 'in-1',
    }, context(accountA, userActor)) as { message_id: string };

    await executeCommand(db, 'message.reply', {
      lead_id: leadId, body: 'Son 3 millones', reply_to_message_id: inbound.message_id,
    }, context(accountA, userActor));

    const [requested] = await db.select().from(outbox)
      .where(eq(outbox.type, 'temari.message.delivery_requested.v1'))
      .orderBy(desc(outbox.createdAt));
    expect(requested?.envelope.data).toMatchObject({
      reply_to: { message_id: inbound.message_id, ref_source: 'wa', ref_id: 'in-1' },
    });
  });
});
