import { asc, eq } from 'drizzle-orm';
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
  systemActor,
  userActor,
} from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { conversations, leads, messages, outbox, properties, zones } from '../db/schema.ts';
import { newId } from '../ids.ts';
import { executeCommand } from '../pipeline.ts';

async function channelsOf(db: Db, conversationId: string) {
  const rows = await db
    .select({ channel: messages.channel, service: messages.service })
    .from(messages)
    .where(eq(messages.conversationId, conversationId));
  const [session] = await db
    .select({ channel: conversations.channel })
    .from(conversations)
    .where(eq(conversations.id, conversationId));
  // Created in the same millisecond is possible: compare the set, not the order.
  return {
    messageChannels: rows.map((row) => `${row.channel}:${row.service ?? ''}`).sort(),
    conversationChannel: session?.channel,
  };
}

describe('message.receive lead stage', () => {
  it('stores an inbound on a discarded lead and emits message.received', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await db.update(leads).set({ stage: 'discarded' }).where(eq(leads.id, leadId));

    const received = await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Sigo interesado en otra opción', channel: 'chat' },
      context(accountA, userActor),
    ) as { message_id: string; conversation_id: string };

    const stored = await db.select().from(messages);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      id: received.message_id,
      direction: 'inbound',
      body: 'Sigo interesado en otra opción',
    });
    const receivedEvents = await db.select().from(outbox)
      .where(eq(outbox.type, 'temari.message.received.v1'));
    expect(receivedEvents).toHaveLength(1);
    expect(receivedEvents[0]?.envelope).toMatchObject({
      subject: `lead/${leadId}`,
      data: {
        lead_id: leadId,
        conversation_id: received.conversation_id,
        message_id: received.message_id,
      },
    });
  });

  it('still refuses an inbound on a trashed lead', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await db.update(leads).set({ stage: 'trash' }).where(eq(leads.id, leadId));

    await expect(executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Hola', channel: 'chat' },
      context(accountA, userActor),
    )).rejects.toMatchObject({ code: 'invalid_input', message: 'lead is trashed' });
    expect(await db.select().from(messages)).toEqual([]);
    expect(await db.select().from(outbox)).toEqual([]);
  });
});

describe('message.receive channel', () => {
  it('stores each message with its own channel and keeps the first-seen one on the session', async () => {
    const db = await freshDb();

    const { leadId } = await seedLead(db);

    const first = await executeCommand(
      db, 'message.receive', { lead_id: leadId, body: 'Hola', channel: 'chat' },
      context(accountA, userActor),
    ) as { conversation_id: string };
    const second = await executeCommand(
      db, 'message.receive', {
        lead_id: leadId,
        body: 'Hola por WhatsApp',
        channel: 'chat', service: 'whatsapp',
        lead_address: '+525512345678',
      },
      context(accountA, userActor),
    ) as { conversation_id: string };

    expect(second.conversation_id).toBe(first.conversation_id);
    expect(await channelsOf(db, first.conversation_id)).toEqual({
      messageChannels: ['chat:', 'chat:whatsapp'],
      conversationChannel: 'chat',
    });
  });
});

describe('message.receive voice', () => {
  it('stores a voice inbound and normalizes its route like a phone channel', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    const received = await executeCommand(
      db,
      'message.receive',
      {
        lead_id: leadId,
        body: 'Hola, llamé para preguntar',
        channel: 'voice',
        lead_address: '+52 55 1234 5678',
      },
      context(accountA, userActor),
    ) as { message_id: string; conversation_id: string };

    const [stored] = await db.select().from(messages).where(eq(messages.id, received.message_id));
    expect(stored).toMatchObject({ channel: 'voice', direction: 'inbound' });
    const [session] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, received.conversation_id));
    expect(session?.meta.transport?.['voice:']).toEqual({
      address: '+525512345678',
      transport_ref: null,
    });
  });
});

describe('message.receive route', () => {
  it('stores the per-channel route from the inbound address and thread and replies on it', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    const received = await executeCommand(
      db,
      'message.receive',
      {
        lead_id: leadId,
        body: 'Hola',
        channel: 'chat', service: 'whatsapp',
        lead_address: '+52 55 1234 5678',
        transport_ref: 'wa_thread_1',
      },
      context(accountA, userActor),
    ) as { conversation_id: string };

    const [session] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, received.conversation_id));
    expect(session?.meta.transport).toEqual({
      'chat:whatsapp': {
        address: '+52 55 1234 5678',
        transport_ref: 'wa_thread_1',
      },
    });

    const reply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Te contesto' },
      context(accountA, userActor),
    ) as { message_id: string };
    const requested = (await db.select().from(outbox))
      .find((row) => row.type === 'temari.message.delivery_requested.v1');
    expect(requested?.envelope.data).toMatchObject({
      message_id: reply.message_id,
      channel: 'chat', service: 'whatsapp',
      address: '+52 55 1234 5678',
      transport_ref: 'wa_thread_1',
    });
  });
});

describe('message.receive ref dedup', () => {
  it('stores a retried inbound once, returning the stored message and no new event', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const input = {
      lead_id: leadId,
      body: 'Hola',
      channel: 'chat' as const,
      ref_source: 'host-app',
      ref_id: 'm-1',
    };

    const first = await executeCommand(
      db, 'message.receive', input, context(accountA, userActor),
    ) as { message_id: string; conversation_id: string; created: boolean };
    const second = await executeCommand(
      db, 'message.receive', input, context(accountA, userActor),
    ) as { message_id: string; conversation_id: string; created: boolean };

    expect(first.created).toBe(true);
    expect(second).toEqual({
      message_id: first.message_id,
      conversation_id: first.conversation_id,
      created: false,
    });
    expect(await db.select().from(messages)).toHaveLength(1);
    const received = await db
      .select()
      .from(outbox)
      .where(eq(outbox.type, 'temari.message.received.v1'));
    expect(received).toHaveLength(1);
    expect(received[0]?.envelope.data).toMatchObject({
      message_id: first.message_id,
      ref_source: 'host-app',
      ref_id: 'm-1',
    });
  });

  it('stores a refless inbound twice', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const input = { lead_id: leadId, body: 'Hola', channel: 'chat' as const };

    const first = await executeCommand(
      db, 'message.receive', input, context(accountA, userActor),
    ) as { message_id: string };
    const second = await executeCommand(
      db, 'message.receive', input, context(accountA, userActor),
    ) as { message_id: string };

    expect(second.message_id).not.toBe(first.message_id);
    expect(await db.select().from(messages)).toHaveLength(2);
    const received = await db
      .select()
      .from(outbox)
      .where(eq(outbox.type, 'temari.message.received.v1'));
    expect(received).toHaveLength(2);
  });

  it('stores the same ref separately in another account', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const { leadId: otherLeadId } = await seedLead(db, { accountId: accountB });
    const input = {
      body: 'Hola',
      channel: 'chat' as const,
      ref_source: 'host-app',
      ref_id: 'm-1',
    };

    const first = await executeCommand(
      db, 'message.receive', { ...input, lead_id: leadId }, context(accountA, userActor),
    ) as { message_id: string };
    const second = await executeCommand(
      db, 'message.receive', { ...input, lead_id: otherLeadId }, context(accountB, userActor),
    ) as { message_id: string };

    expect(second.message_id).not.toBe(first.message_id);
    expect(await db.select().from(messages)).toHaveLength(2);
  });

  it('rejects a half ref', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    await expect(executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Hola', ref_source: 'host-app' },
      context(accountA, userActor),
    )).rejects.toMatchObject({
      code: 'invalid_input',
      issues: expect.arrayContaining([expect.objectContaining({ path: ['ref_id'] })]),
    });
    expect(await db.select().from(messages)).toEqual([]);
  });
});

describe('message.receive transport_ref guard', () => {
  it('rejects a thread ref on the owned channel before persistence', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await expect(executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'hola', transport_ref: 'wa_thread_1' },
      context(accountA, systemActor),
    )).rejects.toMatchObject({ code: 'invalid_input' });
  });
});

describe('message.receive external route guard', () => {
  it('rejects an invalid service slug as invalid_input', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await expect(executeCommand(
      db,
      'message.receive',
      {
        lead_id: leadId,
        body: 'Hola',
        channel: 'chat',
        service: 'Bad Service!',
        lead_address: '+525512345678',
      },
      context(accountA, userActor),
    )).rejects.toMatchObject({ code: 'invalid_input' });
    expect(await db.select().from(messages)).toEqual([]);
  });

  it('accepts chat without a service and no address', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const received = await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Hola por aquí' },
      context(accountA, userActor),
    ) as { message_id: string };
    const [stored] = await db.select().from(messages).where(eq(messages.id, received.message_id));
    expect(stored).toMatchObject({ channel: 'chat', service: null, direction: 'inbound' });
  });

  it('rejects a chat inbound with a service and neither an address nor a stored route', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    await expect(executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Hola', channel: 'chat', service: 'whatsapp' },
      context(accountA, userActor),
    )).rejects.toMatchObject({
      code: 'invalid_input',
      message: 'external inbound needs an address',
    });
    expect(await db.select().from(messages)).toEqual([]);
  });

  // Regression: an external inbound with neither field made a later reply fall back to
  // the session's whatsapp address for an email.
  it('rejects an external inbound whose channel has no route yet', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Hola', channel: 'chat', service: 'whatsapp', lead_address: '+525512345678' },
      context(accountA, userActor),
    );

    await expect(executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Correo sin remitente', channel: 'email' },
      context(accountA, userActor),
    )).rejects.toMatchObject({
      code: 'invalid_input',
      message: 'external inbound needs an address',
    });
    expect(await db.select().from(messages)).toHaveLength(1);
  });

  it('accepts an email inbound carrying only an address and stores its route', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Hola', channel: 'chat', service: 'whatsapp', lead_address: '+525512345678' },
      context(accountA, userActor),
    );

    const received = await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Te escribo por correo', channel: 'email', lead_address: 'Ana@Example.com' },
      context(accountA, userActor),
    ) as { conversation_id: string };

    const [session] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, received.conversation_id));
    expect(session?.meta.transport).toEqual({
      'chat:whatsapp': { address: '+525512345678', transport_ref: null },
      'email:': { address: 'ana@example.com', transport_ref: null },
    });
  });

  it('reuses the channel route when a later inbound carries neither field', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    const first = await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Primer correo', channel: 'email', lead_address: 'ana@example.com' },
      context(accountA, userActor),
    ) as { conversation_id: string };
    const second = await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Segundo correo', channel: 'email' },
      context(accountA, userActor),
    ) as { conversation_id: string };

    expect(second.conversation_id).toBe(first.conversation_id);
    const [session] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, first.conversation_id));
    expect(session?.meta.transport?.['email:'])
      .toEqual({ address: 'ana@example.com', transport_ref: null });
  });
});

describe('message.receive attachments', () => {
  it('stores attachments and carries them on the received event with an empty body', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const attachments = [{
      type: 'image' as const,
      url: 'https://files.example.com/fachada.jpg',
      text: 'Fachada del departamento',
    }];

    const received = await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, channel: 'chat', attachments },
      context(accountA, userActor),
    ) as { message_id: string; conversation_id: string };

    const [stored] = await db.select().from(messages).where(eq(messages.id, received.message_id));
    expect(stored).toMatchObject({ direction: 'inbound', body: '', attachments });
    const [event] = await db
      .select()
      .from(outbox)
      .where(eq(outbox.type, 'temari.message.received.v1'));
    expect(event?.envelope.data).toMatchObject({
      message_id: received.message_id,
      conversation_id: received.conversation_id,
      attachments,
    });
  });
});

describe('message.receive metadata', () => {
  it('stores create metadata and drops null keys', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    await executeCommand(
      db,
      'message.receive',
      {
        lead_id: leadId,
        body: 'Hola desde el marketplace',
        channel: 'chat',
        metadata: { origin: 'marketplace', stale: null },
      },
      context(accountA, userActor),
    );

    const stored = await db.select().from(messages);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.metadata).toEqual({ origin: 'marketplace' });
  });
});

describe('message.receive opt-out refs', () => {
  it('emits lead.opt_out_requested with the lead refs', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db, { ref_source: 'host-app', ref_id: 'lead-1' });

    await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'baja', channel: 'chat' },
      context(accountA, userActor),
    );

    const [event] = await db
      .select()
      .from(outbox)
      .where(eq(outbox.type, 'temari.lead.opt_out_requested.v1'));
    expect(event?.envelope.data).toMatchObject({
      lead_id: leadId,
      ref_source: 'host-app',
      ref_id: 'lead-1',
    });
  });
});

describe('message.receive opt-out intent ignores non-stop phrases', () => {
  async function seedHome(db: Db, accountId: string, place: { name: string; state?: string; city?: string }) {
    await db.insert(properties).values({
      id: newId(),
      accountId,
      kind: 'house',
      active: true,
      ...place,
    });
  }

  async function optOutRequests(db: Db, leadId: string, body: string, accountId = accountA) {
    await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body, channel: 'chat' },
      context(accountId, userActor),
    );
    const events = await db
      .select()
      .from(outbox)
      .where(eq(outbox.type, 'temari.lead.opt_out_requested.v1'));
    return events.length;
  }

  it.each([
    'Av. Baja California 20',
    'Av. Baja-California 20',
    'Av. BAJA   california 20',
    'Av. Baja Norte 20',
    'mira https://example.com/casa-baja-california-20',
    'www.example.com/baja-california',
    'planta baja',
    'la renta más baja',
    'la renta mas bajas',
    'stop by the office',
    'the bus stop is near',
    'metro stop near the flat',
    'a non-stop flight',
    'a one-stop trip',
    'she stops by on Sunday',
  ])('does not request an opt-out for %j when the account has such a home or zone', async (body) => {
    const db = await freshDb();
    await seedHome(db, accountA, { name: 'Casa Sol', state: 'Baja California', city: 'Ensenada' });
    await db.insert(zones).values({
      id: newId(),
      accountId: accountA,
      name: 'Baja Norte',
      members: [{ state: 'Baja California' }],
    });
    const { leadId } = await seedLead(db);

    expect(await optOutRequests(db, leadId, body)).toBe(0);
  });

  it.each([
    ['BAJA', 1],
    ['dame de baja', 1],
    ['Stop', 1],
  ])('does not let a place named only with the keyword excuse %j', async (body, requests) => {
    const db = await freshDb();
    await db.insert(zones).values({
      id: newId(),
      accountId: accountA,
      name: 'Baja',
      members: [{ state: 'Baja California' }],
    });
    await seedHome(db, accountA, { name: 'Stop' });
    const { leadId } = await seedLead(db);

    expect(await optOutRequests(db, leadId, body)).toBe(requests);
  });

  it('keeps a Baja California phrase a request when the account has no such home', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    expect(await optOutRequests(db, leadId, 'Av. Baja California 20')).toBe(1);
  });

  it('does not let another account home excuse a Baja California phrase', async () => {
    const db = await freshDb();
    await seedHome(db, accountB, { name: 'Casa Sol', state: 'Baja California' });
    const { leadId } = await seedLead(db);

    expect(await optOutRequests(db, leadId, 'Av. Baja California 20')).toBe(1);
  });

  it.each([
    'BAJA',
    'dame de baja',
    'quiero la baja',
    'stop',
    'no me escriban',
    'vivo en Baja California, denme de baja',
    'https://example.com/casa stop',
    'https://example.com/casa,stop',
    'https://example.com/casa;stop',
    'do not contact',
    "don't contact",
    'don\u2019t contact',
    'do not message',
    "don't message",
    'don\u2019t message',
    'do not text',
    "don't text",
    'don\u2019t text',
  ])('still requests an opt-out for %j', async (body) => {
    const db = await freshDb();
    await seedHome(db, accountA, { name: 'Casa Sol', state: 'Baja California', city: 'Ensenada' });
    const { leadId } = await seedLead(db);

    expect(await optOutRequests(db, leadId, body)).toBe(1);
  });
});

describe('message.receive reply_until', () => {
  it('stores reply_until on the lead, latest wins, and keeps it when absent', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const first = '2026-01-10T18:30:00-06:00';
    const second = '2026-01-11T09:00:00-06:00';

    await executeCommand(
      db, 'message.receive', { lead_id: leadId, body: 'Hola', reply_until: first },
      context(accountA, userActor),
    );
    const afterFirst = await db.select({ replyUntil: leads.replyUntil }).from(leads)
      .where(eq(leads.id, leadId));
    expect(afterFirst[0]?.replyUntil).toEqual(new Date(first));

    await executeCommand(
      db, 'message.receive', { lead_id: leadId, body: 'Otra vez', reply_until: second },
      context(accountA, userActor),
    );
    const afterSecond = await db.select({ replyUntil: leads.replyUntil }).from(leads)
      .where(eq(leads.id, leadId));
    expect(afterSecond[0]?.replyUntil).toEqual(new Date(second));

    await executeCommand(
      db, 'message.receive', { lead_id: leadId, body: 'Sin ventana' },
      context(accountA, userActor),
    );
    const afterAbsent = await db.select({ replyUntil: leads.replyUntil }).from(leads)
      .where(eq(leads.id, leadId));
    expect(afterAbsent[0]?.replyUntil).toEqual(new Date(second));
  });

  it('does not change reply_until on a transport dedupe hit', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const first = '2026-01-10T18:30:00-06:00';
    const retry = '2026-01-11T09:00:00-06:00';

    await executeCommand(db, 'message.receive', {
      lead_id: leadId,
      body: 'Hola',
      ref_source: 'host-app',
      ref_id: 'host-1',
      reply_until: first,
    }, context(accountA, userActor));
    await executeCommand(db, 'message.receive', {
      lead_id: leadId,
      body: 'Hola',
      ref_source: 'host-app',
      ref_id: 'host-1',
      reply_until: retry,
    }, context(accountA, userActor));

    expect(await db.select().from(messages)).toHaveLength(1);
    const [lead] = await db.select({ replyUntil: leads.replyUntil }).from(leads)
      .where(eq(leads.id, leadId));
    expect(lead?.replyUntil).toEqual(new Date(first));
  });

  it('rejects an invalid reply_until', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    await expect(executeCommand(
      db, 'message.receive', { lead_id: leadId, body: 'Hola', reply_until: 'mañana' },
      context(accountA, userActor),
    )).rejects.toMatchObject({ code: 'invalid_input' });
    expect(await db.select().from(messages)).toEqual([]);
  });
});

describe('message.receive reopens an assistant discard', () => {
  async function stageMoves(db: Db, leadId: string) {
    const rows = await db.select().from(outbox)
      .where(eq(outbox.type, 'temari.lead.stage_changed.v1'))
      .orderBy(asc(outbox.createdAt));
    return rows
      .filter((row) => row.subject === `lead/${leadId}`)
      .map((row) => {
        const data = row.envelope.data as { from: string; to: string };
        return { from: data.from, to: data.to };
      });
  }

  async function currentStage(db: Db, leadId: string) {
    const [lead] = await db.select({ stage: leads.stage }).from(leads)
      .where(eq(leads.id, leadId));
    return lead?.stage;
  }

  it('moves an assistant-discarded lead to new on its next inbound', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await executeCommand(db, 'lead.discard', { lead_id: leadId, reason: 'no encaja' },
      context(accountA, assistantActor));

    const received = await executeCommand(
      db, 'message.receive', { lead_id: leadId, body: 'Sigo interesado' },
      context(accountA, userActor),
    ) as { message_id: string };

    expect(await currentStage(db, leadId)).toBe('new');
    expect(await stageMoves(db, leadId)).toEqual([
      { from: 'new', to: 'discarded' },
      { from: 'discarded', to: 'new' },
    ]);
    const received_events = await db.select().from(outbox)
      .where(eq(outbox.type, 'temari.message.received.v1'));
    expect(received_events).toHaveLength(1);
    expect(received_events[0]?.envelope.data).toMatchObject({ message_id: received.message_id });
  });

  it.each([
    ['operator', operatorActor],
    ['api_key', apiKeyActor],
  ])('keeps a lead discarded by %s', async (_name, actor) => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await executeCommand(db, 'lead.discard', { lead_id: leadId, reason: 'no encaja' }, context(accountA, actor));

    await executeCommand(
      db, 'message.receive', { lead_id: leadId, body: 'Sigo interesado' },
      context(accountA, userActor),
    );

    expect(await currentStage(db, leadId)).toBe('discarded');
    expect(await stageMoves(db, leadId)).toEqual([{ from: 'new', to: 'discarded' }]);
  });

  it('keeps a lead discarded when a person reopened and discarded it again', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await executeCommand(db, 'lead.discard', { lead_id: leadId, reason: 'no encaja' },
      context(accountA, assistantActor));
    await executeCommand(db, 'lead.reopen', { lead_id: leadId, reason: 'no encaja' }, context(accountA, userActor));
    await executeCommand(db, 'lead.discard', { lead_id: leadId, reason: 'no encaja' },
      context(accountA, operatorActor));

    await executeCommand(
      db, 'message.receive', { lead_id: leadId, body: 'Sigo interesado' },
      context(accountA, userActor),
    );

    expect(await currentStage(db, leadId)).toBe('discarded');
  });

  it('keeps an assistant-discarded lead closed when the inbound asks to stop', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await executeCommand(db, 'lead.discard', { lead_id: leadId, reason: 'no encaja' },
      context(accountA, assistantActor));

    await executeCommand(
      db, 'message.receive', { lead_id: leadId, body: 'baja' },
      context(accountA, userActor),
    );

    expect(await currentStage(db, leadId)).toBe('discarded');
    const [session] = await db.select({ optOutRequestedAt: conversations.optOutRequestedAt })
      .from(conversations);
    expect(session?.optOutRequestedAt).not.toBeNull();
  });

  it('keeps an assistant-discarded lead closed when a person took over', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db, { assistantState: 'handoff' });
    await executeCommand(db, 'lead.discard', { lead_id: leadId, reason: 'no encaja' },
      context(accountA, assistantActor));

    await executeCommand(
      db, 'message.receive', { lead_id: leadId, body: 'Sigo interesado' },
      context(accountA, userActor),
    );

    expect(await currentStage(db, leadId)).toBe('discarded');
  });

  it('stores and moves once when the same inbound ref is sent twice', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await executeCommand(db, 'lead.discard', { lead_id: leadId, reason: 'no encaja' },
      context(accountA, assistantActor));

    const input = {
      lead_id: leadId,
      body: 'Sigo interesado',
      ref_source: 'host-app',
      ref_id: 'host-1',
    };
    await executeCommand(db, 'message.receive', input, context(accountA, userActor));
    await executeCommand(db, 'message.receive', input, context(accountA, userActor));

    expect(await db.select().from(messages)).toHaveLength(1);
    expect(await stageMoves(db, leadId)).toEqual([
      { from: 'new', to: 'discarded' },
      { from: 'discarded', to: 'new' },
    ]);
  });
});

describe('message.receive reply_to', () => {
  it('stores the answered message by id, by ref or by text only, and an unknown target is kept', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const first = await executeCommand(db, 'message.receive', {
      lead_id: leadId, body: 'Hola', channel: 'chat', ref_source: 'wa', ref_id: 'm1',
    }, context(accountA, userActor)) as { message_id: string };

    const byId = await executeCommand(db, 'message.receive', {
      lead_id: leadId, body: 'Sí', channel: 'chat', reply_to: { message_id: first.message_id },
    }, context(accountA, userActor)) as { message_id: string };
    const byRef = await executeCommand(db, 'message.receive', {
      lead_id: leadId, body: 'Sí, el jueves', channel: 'chat', reply_to: { ref_source: 'wa', ref_id: 'm1' },
    }, context(accountA, userActor)) as { message_id: string };
    const byText = await executeCommand(db, 'message.receive', {
      lead_id: leadId, body: 'Y el martes', channel: 'chat', reply_to: { text: 'Te paso el precio' },
    }, context(accountA, userActor)) as { message_id: string };
    const unknown = await executeCommand(db, 'message.receive', {
      lead_id: leadId, body: 'Ok', channel: 'chat', reply_to: { message_id: newId() },
    }, context(accountA, userActor)) as { created: boolean };

    const metaOf = async (id: string) => (await db.select({ meta: messages.meta }).from(messages)
      .where(eq(messages.id, id)))[0]?.meta;
    expect(await metaOf(byId.message_id)).toEqual({ reply_to: { message_id: first.message_id } });
    expect(await metaOf(byRef.message_id)).toEqual({ reply_to: { ref_source: 'wa', ref_id: 'm1' } });
    expect(await metaOf(byText.message_id)).toEqual({ reply_to: { text: 'Te paso el precio' } });
    expect(unknown.created).toBe(true);
  });

  it('refuses message_id together with a ref pair', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    await expect(executeCommand(db, 'message.receive', {
      lead_id: leadId, body: 'Hola', channel: 'chat',
      reply_to: { message_id: newId(), ref_source: 'wa', ref_id: 'm1' },
    }, context(accountA, userActor))).rejects.toThrow();
  });

  it('never reads a quoted BAJA as an opt-out request', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    await executeCommand(db, 'message.receive', {
      lead_id: leadId, body: 'Hola, ¿sigue disponible?', channel: 'chat', reply_to: { text: 'BAJA' },
    }, context(accountA, userActor));

    const requested = await db.select().from(outbox)
      .where(eq(outbox.type, 'temari.lead.opt_out_requested.v1'));
    expect(requested).toEqual([]);
  });
});
