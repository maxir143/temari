import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { isSimulatedAddress } from '../conversations/simulated.ts';
import {
  accountA,
  context,
  freshDb,
  userActor,
} from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import {
  connections,
  conversations,
  leadContacts,
  leads,
  messages,
  outbox,
} from '../db/schema.ts';
import { withAccount } from '../db/scope.ts';
import { newId } from '../ids.ts';
import { executeCommand, type EmittedEvent } from '../pipeline.ts';
import { messageReceiveSimulatedHandler } from './message-receive-simulated.ts';
import { messageSendHandler } from './message-send.ts';

type ReceiveResult = { output: { message_id: string; duplicate: boolean }; events: EmittedEvent[] };

const reservedPhone = '+52 55 5555 5501';
const reservedEmail = 'operator@example.com';

function receive(db: Db, input: unknown): Promise<ReceiveResult> {
  return withAccount(db, accountA, (tx) =>
    messageReceiveSimulatedHandler(tx, input, context(accountA, userActor))) as Promise<ReceiveResult>;
}

function send(db: Db, input: unknown): Promise<{ output: { message_id: string }; events: EmittedEvent[] }> {
  return withAccount(db, accountA, (tx) =>
    messageSendHandler(tx, input, context(accountA, userActor))) as Promise<{ output: { message_id: string }; events: EmittedEvent[] }>;
}

async function seed(db: Db, contact: { phone?: string | null; email?: string | null } = {}) {
  const leadId = newId();
  const connectionId = newId();
  await db.insert(leads).values({
    id: leadId,
    accountId: accountA,
    assistantState: 'active',
  });
  await db.insert(leadContacts).values([
    ...(contact.phone === null ? [] : [{
      id: newId(),
      accountId: accountA,
      leadId,
      kind: 'phone' as const,
      value: contact.phone ?? reservedPhone,
      isPrimary: true,
    }]),
    ...(contact.email === null || !('email' in contact) ? [] : [{
      id: newId(),
      accountId: accountA,
      leadId,
      kind: 'email' as const,
      value: contact.email!,
      isPrimary: true,
    }]),
  ]);
  await db.insert(connections).values({
    id: connectionId,
    accountId: accountA,
    source: 'simulated',
    name: 'Simulated chat',
    status: 'active',
  });
  return { leadId, connectionId };
}

describe('simulated chat', () => {
  let db: Db;

  beforeEach(async () => {
    db = await freshDb();
  });

  it('rejects a lead without a reserved test contact', async () => {
    const { leadId } = await seed(db, { phone: '+52 55 1234 5678', email: null });
    await expect(receive(db, { lead_id: leadId, channel: 'whatsapp', body: 'Hola' }))
      .rejects.toMatchObject({
        code: 'invalid_input',
        message: 'Este lead no tiene un contacto de prueba reservado para este canal',
      });
    expect(await db.select().from(messages)).toEqual([]);
  });

  it('stores the inbound message on the reserved contact and emits message.received', async () => {
    const { leadId, connectionId } = await seed(db, { email: reservedEmail });
    const result = await receive(db, {
      lead_id: leadId,
      channel: 'email',
      body: 'Hola, soy el operador',
    });
    expect(result.output.duplicate).toBe(false);
    const [message] = await db.select().from(messages);
    expect(message).toMatchObject({
      id: result.output.message_id,
      accountId: accountA,
      direction: 'inbound',
      body: 'Hola, soy el operador',
      status: 'received',
      sentBy: userActor,
    });
    expect(message?.providerMessageId).toMatch(/^sim:/);
    const [conversation] = await db.select().from(conversations);
    expect(conversation).toMatchObject({
      leadId,
      channel: 'email',
      connectionId,
      leadAddress: reservedEmail,
    });
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({
      type: 'temari.message.received.v1',
      accountId: accountA,
      subject: `message/${result.output.message_id}`,
      data: {
        message_id: result.output.message_id,
        conversation_id: conversation?.id,
        lead_id: leadId,
      },
    });
    const { leadId: secondLeadId } = await seed(db, {
      email: 'operator2@example.com',
      phone: null,
    });
    await executeCommand(
      db,
      'message.receive_simulated',
      { lead_id: secondLeadId, channel: 'email', body: 'Hola' },
      context(accountA, userActor),
    );
    const [row] = await db.select().from(outbox);
    expect(row?.type).toBe('temari.message.received.v1');
  });

  it('reuses the reserved lead for a phone conversation', async () => {
    const { leadId } = await seed(db, { phone: '+525555555501', email: null });
    const result = await receive(db, {
      lead_id: leadId,
      channel: 'whatsapp',
      body: 'Hola desde el simulador',
    });
    const [conversation] = await db.select().from(conversations);
    expect(conversation).toMatchObject({ leadId, channel: 'whatsapp' });
    expect(result.events.map((event) => event.type)).toEqual(['temari.message.received.v1']);
    expect(await db.select().from(leads)).toHaveLength(1);
  });

  it('rejects a simulated connection when the resolved address is not reserved', async () => {
    const { leadId, connectionId } = await seed(db, { phone: '+52 55 1234 5678', email: null });
    await expect(send(db, {
      lead_id: leadId,
      channel: 'sms',
      connection_id: connectionId,
      body: 'Hola',
    })).rejects.toMatchObject({
      code: 'invalid_input',
      message: 'Solo se puede enviar al contacto de prueba reservado',
    });
    expect(await db.select().from(messages)).toEqual([]);
  });

  it('accepts a simulated connection for the reserved phone', async () => {
    const { leadId, connectionId } = await seed(db, { email: null });
    const result = await send(db, {
      lead_id: leadId,
      channel: 'whatsapp',
      connection_id: connectionId,
      body: 'Hola operador',
    });
    const [message] = await db.select().from(messages);
    expect(message).toMatchObject({
      id: result.output.message_id,
      status: 'queued',
      templateKey: null,
    });
    const [conversation] = await db.select().from(conversations)
      .where(and(eq(conversations.channel, 'whatsapp'), eq(conversations.connectionId, connectionId)));
    expect(conversation?.leadAddress).toBe('+525555555501');
  });

  it('requires an active simulated connection', async () => {
    const { leadId, connectionId } = await seed(db, { email: reservedEmail });
    await db.update(connections)
      .set({ status: 'disabled' })
      .where(eq(connections.id, connectionId));
    await expect(receive(db, { lead_id: leadId, channel: 'email', body: 'Hola' }))
      .rejects.toMatchObject({ code: 'invalid_input' });
  });

  it('gate module accepts both reserved domains and the MX test pattern', () => {
    expect(isSimulatedAddress('ope@example.com', 'email', 'ES')).toBe(true);
    expect(isSimulatedAddress(reservedPhone, 'sms', 'MX')).toBe(true);
  });
});
