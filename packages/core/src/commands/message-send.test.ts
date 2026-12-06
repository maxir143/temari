import type { Actor } from '@temari/contracts';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { connections, conversations, leads, messages } from '../db/schema.ts';
import { withAccount } from '../db/scope.ts';
import { newId } from '../ids.ts';
import type { EmittedEvent } from '../pipeline.ts';
import {
  accountA,
  assistantActor,
  apiKeyActor,
  context,
  email,
  freshDb,
  integrationActor,
  phone,
  seedLead,
  systemActor,
  userActor,
} from '../conversations/test-support.ts';
import { isInternalEvent } from '@temari/contracts';
import { leadHandoffHandler } from './lead-handoff.ts';
import { messageSendHandler } from './message-send.ts';

type SendResult = { output: { message_id: string }; events: EmittedEvent[] };

function send(db: Db, input: unknown, actor: Actor = apiKeyActor): Promise<SendResult> {
  return withAccount(db, accountA, (tx) =>
    messageSendHandler(tx, input, context(accountA, actor))) as Promise<SendResult>;
}

async function seedConversation(
  db: Db,
  input: {
    leadId: string;
    connectionId: string;
    leadAddress?: string;
    lastInboundAt?: Date | null;
    optOutRequestedAt?: Date | null;
  },
): Promise<string> {
  const id = newId();
  await db.insert(conversations).values({
    id,
    accountId: accountA,
    leadId: input.leadId,
    channel: 'whatsapp',
    connectionId: input.connectionId,
    leadAddress: input.leadAddress ?? phone,
    lastInboundAt: input.lastInboundAt ?? null,
    optOutRequestedAt: input.optOutRequestedAt ?? null,
  });
  return id;
}

describe('message.send', () => {
  let db: Db;
  let leadId: string;
  let connectionId: string;

  beforeEach(async () => {
    db = await freshDb();
    ({ leadId, connectionId } = await seedLead(db));
  });

  it('queues an outbound message and emits the internal request', async () => {
    await seedConversation(db, { leadId, connectionId, lastInboundAt: new Date() });
    const result = await send(db, {
      lead_id: leadId,
      channel: 'whatsapp',
      connection_id: connectionId,
      body: 'Hola Ana',
    });

    const [message] = await db.select().from(messages);
    expect(message).toMatchObject({
      id: result.output.message_id,
      accountId: accountA,
      direction: 'outbound',
      body: 'Hola Ana',
      status: 'queued',
      sentBy: apiKeyActor,
    });
    const [conversation] = await db.select().from(conversations);
    expect(conversation).toMatchObject({
      accountId: accountA,
      leadId,
      channel: 'whatsapp',
      connectionId,
      leadAddress: phone,
    });

    expect(result.events).toHaveLength(2);
    expect(result.events[0]).toMatchObject({
      type: 'temari.message.outbound_requested.v1',
      accountId: accountA,
      subject: `message/${result.output.message_id}`,
      data: {
        message_id: result.output.message_id,
        conversation_id: conversation?.id,
        channel: 'whatsapp',
        connection_id: connectionId,
      },
    });
    expect(Object.keys(result.events[0]!.data as object).sort()).toEqual([
      'channel',
      'connection_id',
      'conversation_id',
      'message_id',
    ]);
    expect(result.events[0]!.lane).toBe(`send:${connectionId}`);
    expect(isInternalEvent(result.events[0]!.type)).toBe(true);
    expect(result.events[1]).toMatchObject({
      type: 'temari.lead.stage_changed.v1',
      data: { lead_id: leadId, from: 'new', to: 'contacted' },
    });
  });

  it('moves a new lead to contacted when it queues a message', async () => {
    const [before] = await db.select().from(leads).where(eq(leads.id, leadId));
    expect(before?.stage).toBe('new');

    await send(db, {
      lead_id: leadId,
      channel: 'whatsapp',
      connection_id: connectionId,
      body: 'Hola',
      template_key: 'welcome_v1',
    });

    const [after] = await db.select().from(leads).where(eq(leads.id, leadId));
    expect(after?.stage).toBe('contacted');
    expect(await db.select().from(messages)).toHaveLength(1);
  });

  it('requires a template outside the WhatsApp window', async () => {
    await seedConversation(db, {
      leadId,
      connectionId,
      lastInboundAt: new Date('2026-12-01T00:00:00.000Z'),
    });
    const input = {
      lead_id: leadId,
      channel: 'whatsapp',
      connection_id: connectionId,
      body: 'Hola',
    };

    await expect(send(db, input)).rejects.toMatchObject({
      code: 'send_blocked',
      message: 'template_required',
    });
    expect(await db.select().from(messages)).toEqual([]);

    const result = await send(db, { ...input, template_key: 'welcome_v1' });
    const [message] = await db.select().from(messages);
    expect(message).toMatchObject({
      id: result.output.message_id,
      templateKey: 'welcome_v1',
      status: 'queued',
    });
  });

  it('blocks the assistant with an open intent, but lets a human send', async () => {
    await seedConversation(db, {
      leadId,
      connectionId,
      lastInboundAt: new Date(),
      optOutRequestedAt: new Date(),
    });
    const input = {
      lead_id: leadId,
      channel: 'whatsapp',
      connection_id: connectionId,
      body: '¿Sigues interesado?',
    };

    await expect(send(db, input, assistantActor)).rejects.toMatchObject({
      code: 'send_blocked',
      message: 'opt_out_pending',
    });
    await expect(send(db, input, userActor)).resolves.toMatchObject({
      output: { message_id: expect.any(String) },
    });
  });

  it('serializes an assistant send with a handoff that commits first', async () => {
    await seedConversation(db, { leadId, connectionId, lastInboundAt: new Date() });
    const input = {
      lead_id: leadId,
      channel: 'whatsapp' as const,
      connection_id: connectionId,
      body: 'Hola',
    };

    let signalLocked!: () => void;
    const locked = new Promise<void>((resolve) => { signalLocked = resolve; });
    let allowCommit!: () => void;
    const canCommit = new Promise<void>((resolve) => { allowCommit = resolve; });

    const handoff = withAccount(db, accountA, async (tx) => {
      await leadHandoffHandler(
        tx, { lead_id: leadId, reason: 'humano' }, context(accountA, userActor),
      );
      signalLocked();
      await canCommit;
    });

    await locked;
    const sending = send(db, input, assistantActor);
    // Let the send reach the lead row lock before the handoff transaction commits.
    await new Promise((resolve) => setTimeout(resolve, 25));
    allowCommit();
    await handoff;

    await expect(sending).rejects.toMatchObject({
      code: 'send_blocked',
      message: 'assistant_paused',
    });
    expect(await db.select().from(messages)).toEqual([]);
  });

  it('blocks opted_out leads for every actor', async () => {
    const optedOutLead = await seedLead(db, {
      assistantState: 'opted_out',
      leadPhone: '+525512345679',
      leadEmail: 'otra@example.com',
    });
    for (const actor of [apiKeyActor, userActor, assistantActor, integrationActor, systemActor]) {
      await expect(send(db, {
        lead_id: optedOutLead.leadId,
        channel: 'whatsapp',
        connection_id: connectionId,
        body: 'Hola',
      }, actor)).rejects.toMatchObject({ code: 'send_blocked', message: 'opted_out' });
    }
  });

  it('blocks an assistant send to a trashed lead but lets a human send', async () => {
    await db.update(leads).set({ stage: 'trash' }).where(eq(leads.id, leadId));
    await seedConversation(db, { leadId, connectionId, lastInboundAt: new Date() });
    const input = {
      lead_id: leadId,
      channel: 'whatsapp' as const,
      connection_id: connectionId,
      body: 'Hola',
    };

    await expect(send(db, input, assistantActor)).rejects.toMatchObject({
      code: 'send_blocked',
      message: 'lead_trashed',
    });
    await expect(send(db, input, userActor)).resolves.toMatchObject({
      output: { message_id: expect.any(String) },
    });
    const [lead] = await db.select().from(leads).where(eq(leads.id, leadId));
    expect(lead?.stage).toBe('trash');
  });

  it('enforces intent before pause and template for the assistant in message.send', async () => {
    const paused = await seedLead(db, {
      assistantState: 'paused',
      leadPhone: '+525512345680',
      leadEmail: 'pausa@example.com',
    });
    await seedConversation(db, {
      leadId: paused.leadId,
      connectionId: paused.connectionId,
      leadAddress: '+525512345680',
      lastInboundAt: new Date('2026-12-01T00:00:00.000Z'),
      optOutRequestedAt: new Date(),
    });
    const input = {
      lead_id: paused.leadId,
      channel: 'whatsapp' as const,
      connection_id: paused.connectionId,
      body: 'Hola',
    };

    await expect(send(db, input, assistantActor)).rejects.toMatchObject({
      code: 'send_blocked',
      message: 'opt_out_pending',
    });
    await expect(send(db, { ...input, template_key: 'welcome_v1' }, assistantActor))
      .rejects.toMatchObject({ code: 'send_blocked', message: 'opt_out_pending' });
    for (const actor of [apiKeyActor, userActor, integrationActor, systemActor]) {
      await expect(send(db, input, actor)).rejects.toMatchObject({
        code: 'send_blocked',
        message: 'template_required',
      });
      await expect(send(db, { ...input, template_key: 'welcome_v1' }, actor))
        .resolves.toMatchObject({ output: { message_id: expect.any(String) } });
    }
  });

  it.each([
    ['whatsapp', 'api', phone],
    ['sms', 'gmail', phone],
    ['email', 'twilio', email],
  ] as const)('rejects %s on a %s connection', async (channel, source, to) => {
    const [unsupported] = await db.insert(connections).values({
      id: newId(),
      accountId: accountA,
      source,
      name: 'Unsupported channel',
    }).returning({ id: connections.id });

    await expect(send(db, {
      lead_id: leadId,
      channel,
      connection_id: unsupported!.id,
      to,
      body: 'Hola',
    })).rejects.toMatchObject({
      code: 'invalid_input',
      message: 'connection does not support channel',
    });
    expect(await db.select().from(messages)).toEqual([]);
  });

  it.each([
    ['email', 'gmail'],
    ['email', 'outlook'],
    ['sms', 'twilio'],
  ] as const)('accepts %s on a supported %s connection', async (channel, source) => {
    const [supported] = await db.insert(connections).values({
      id: newId(),
      accountId: accountA,
      source,
      name: 'Supported channel',
    }).returning({ id: connections.id });

    const result = await send(db, {
      lead_id: leadId,
      channel,
      connection_id: supported!.id,
      to: channel === 'email' ? email : phone,
      body: 'Hola',
    });
    const [message] = await db.select().from(messages);
    expect(message).toMatchObject({ id: result.output.message_id, status: 'queued' });
  });

  it('rejects a disabled connection', async () => {
    await db.update(connections)
      .set({ status: 'disabled' })
      .where(eq(connections.id, connectionId));

    await expect(send(db, {
      lead_id: leadId,
      channel: 'whatsapp',
      connection_id: connectionId,
      body: 'Hola',
    })).rejects.toMatchObject({ code: 'invalid_input', message: 'connection disabled' });
    expect(await db.select().from(messages)).toEqual([]);
  });

  it('persists template_vars in the message meta', async () => {
    const result = await send(db, {
      lead_id: leadId,
      channel: 'whatsapp',
      connection_id: connectionId,
      body: 'Hola',
      template_key: 'welcome_v1',
      template_vars: { name: 'Ana' },
    });

    const [message] = await db.select().from(messages);
    expect(message).toMatchObject({
      id: result.output.message_id,
      templateKey: 'welcome_v1',
      meta: { template_vars: { name: 'Ana' } },
    });
  });

  it('uses the latest opt-out intent across all conversations of the lead', async () => {
    await seedConversation(db, { leadId, connectionId, lastInboundAt: new Date() });
    await db.insert(conversations).values({
      id: newId(),
      accountId: accountA,
      leadId,
      channel: 'email',
      connectionId,
      leadAddress: email,
      lastInboundAt: new Date(),
      optOutRequestedAt: new Date('2026-12-03T18:00:00.000Z'),
    });
    const input = {
      lead_id: leadId,
      channel: 'whatsapp' as const,
      connection_id: connectionId,
      body: 'Hola',
    };

    await expect(send(db, input, assistantActor)).rejects.toMatchObject({
      code: 'send_blocked',
      message: 'opt_out_pending',
    });
    await expect(send(db, input, userActor)).resolves.toMatchObject({
      output: { message_id: expect.any(String) },
    });
  });

  it('enforces pause before template for the assistant in message.send', async () => {
    const handedOff = await seedLead(db, {
      assistantState: 'handoff',
      leadPhone: '+525512345681',
      leadEmail: 'handoff@example.com',
    });
    await seedConversation(db, {
      leadId: handedOff.leadId,
      connectionId: handedOff.connectionId,
      leadAddress: '+525512345681',
      lastInboundAt: new Date('2026-12-01T00:00:00.000Z'),
    });
    const input = {
      lead_id: handedOff.leadId,
      channel: 'whatsapp' as const,
      connection_id: handedOff.connectionId,
      body: 'Hola',
    };

    await expect(send(db, input, assistantActor)).rejects.toMatchObject({
      code: 'send_blocked',
      message: 'assistant_paused',
    });
    await expect(send(db, { ...input, template_key: 'welcome_v1' }, assistantActor))
      .rejects.toMatchObject({ code: 'send_blocked', message: 'assistant_paused' });
    await expect(send(db, input, userActor)).rejects.toMatchObject({
      code: 'send_blocked',
      message: 'template_required',
    });
    await expect(send(db, { ...input, template_key: 'welcome_v1' }, userActor))
      .resolves.toMatchObject({ output: { message_id: expect.any(String) } });
  });
});
