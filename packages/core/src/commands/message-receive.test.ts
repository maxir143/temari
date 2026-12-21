import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  accountA,
  accountB,
  context,
  freshDb,
  seedLead,
  systemActor,
  userActor,
} from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { connections, conversations, leads, messages, outbox } from '../db/schema.ts';
import { newId } from '../ids.ts';
import { executeCommand } from '../pipeline.ts';

async function addConnection(
  db: Db,
  accountId: string,
  source: 'whatsapp' | 'sms' | 'email',
  status: 'active' | 'disabled' = 'active',
): Promise<string> {
  const id = newId();
  await db.insert(connections).values({ id, accountId, source, name: `Test ${source}`, status });
  return id;
}

async function channelsOf(db: Db, conversationId: string) {
  const rows = await db
    .select({ channel: messages.channel })
    .from(messages)
    .where(eq(messages.conversationId, conversationId));
  const [session] = await db
    .select({ channel: conversations.channel })
    .from(conversations)
    .where(eq(conversations.id, conversationId));
  // Created in the same millisecond is possible: compare the set, not the order.
  return {
    messageChannels: rows.map((row) => row.channel).sort(),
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
      { lead_id: leadId, body: 'Sigo interesado en otra opción', channel: 'internal' },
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
      { lead_id: leadId, body: 'Hola', channel: 'internal' },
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
      db, 'message.receive', { lead_id: leadId, body: 'Hola', channel: 'internal' },
      context(accountA, userActor),
    ) as { conversation_id: string };
    const whatsappConnection = await addConnection(db, accountA, 'whatsapp');
    const second = await executeCommand(
      db, 'message.receive', {
        lead_id: leadId,
        body: 'Hola por WhatsApp',
        channel: 'whatsapp',
        connection_id: whatsappConnection,
      },
      context(accountA, userActor),
    ) as { conversation_id: string };

    expect(second.conversation_id).toBe(first.conversation_id);
    expect(await channelsOf(db, first.conversation_id)).toEqual({
      messageChannels: ['internal', 'whatsapp'],
      conversationChannel: 'internal',
    });
  });
});

describe('message.receive connection', () => {
  it('rejects a connection another account owns', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const foreign = await addConnection(db, accountB, 'whatsapp');

    await expect(executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Hola', channel: 'whatsapp', connection_id: foreign },
      context(accountA, userActor),
    )).rejects.toMatchObject({ code: 'invalid_input', message: 'connection not found' });
    expect(await db.select().from(messages)).toEqual([]);
  });

  it('rejects an own connection that does not carry the message channel', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const whatsappConnection = await addConnection(db, accountA, 'whatsapp');

    await expect(executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Hola', channel: 'email', connection_id: whatsappConnection },
      context(accountA, userActor),
    )).rejects.toMatchObject({
      code: 'invalid_input',
      message: 'connection does not carry this channel',
    });
    expect(await db.select().from(messages)).toEqual([]);
  });

  it('rejects a disabled connection', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const disabled = await addConnection(db, accountA, 'whatsapp', 'disabled');

    await expect(executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Hola', channel: 'whatsapp', connection_id: disabled },
      context(accountA, userActor),
    )).rejects.toMatchObject({ code: 'invalid_input', message: 'connection is disabled' });
  });

  it('stores the per-channel route from the inbound connection and address', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const whatsappConnection = await addConnection(db, accountA, 'whatsapp');

    const received = await executeCommand(
      db,
      'message.receive',
      {
        lead_id: leadId,
        body: 'Hola',
        channel: 'whatsapp',
        connection_id: whatsappConnection,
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
      whatsapp: {
        connection_id: whatsappConnection,
        address: '+525512345678',
        transport_ref: 'wa_thread_1',
      },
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
      channel: 'internal' as const,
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
    const input = { lead_id: leadId, body: 'Hola', channel: 'internal' as const };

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
      channel: 'internal' as const,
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
  // Regression: an external inbound with neither field made a later reply fall back to
  // the session's whatsapp connection and phone number for an email.
  it('rejects an external inbound whose channel has no route yet', async () => {
    const db = await freshDb();
    const { leadId, connectionId } = await seedLead(db, { connectionSource: 'whatsapp' });
    await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Hola', channel: 'whatsapp', connection_id: connectionId },
      context(accountA, userActor),
    );

    await expect(executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Correo sin remitente', channel: 'email' },
      context(accountA, userActor),
    )).rejects.toMatchObject({
      code: 'invalid_input',
      message: 'external inbound needs a connection or an address',
    });
    expect(await db.select().from(messages)).toHaveLength(1);
  });

  it('accepts an email inbound carrying only an address and stores a null connection', async () => {
    const db = await freshDb();
    const { leadId, connectionId } = await seedLead(db, { connectionSource: 'whatsapp' });
    await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Hola', channel: 'whatsapp', connection_id: connectionId },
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
      whatsapp: { connection_id: connectionId, address: null, transport_ref: null },
      email: { connection_id: null, address: 'ana@example.com', transport_ref: null },
    });
  });

  it('reuses the channel route when a later inbound carries neither field', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db, { connectionSource: 'whatsapp' });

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
    expect(session?.meta.transport?.email)
      .toEqual({ connection_id: null, address: 'ana@example.com', transport_ref: null });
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
        channel: 'internal',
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
      { lead_id: leadId, body: 'baja', channel: 'internal' },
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
