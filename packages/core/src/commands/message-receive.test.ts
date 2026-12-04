import { eq, ne } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  accountA,
  context,
  freshDb,
  integrationActor,
  phone,
  seedLead,
} from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { conversations, leadInquiries, leads, messages, outbox } from '../db/schema.ts';
import { withAccount } from '../db/scope.ts';
import { newId } from '../ids.ts';
import { executeCommand, type EmittedEvent } from '../pipeline.ts';
import { messageReceiveHandler } from './message-receive.ts';

type ReceiveResult = { output: { message_id: string; duplicate: boolean }; events: EmittedEvent[] };

const receivedAt = '2026-12-03T18:00:00.000Z';

function receive(db: Db, input: unknown): Promise<ReceiveResult> {
  return withAccount(db, accountA, (tx) =>
    messageReceiveHandler(tx, input, context(accountA, integrationActor))) as Promise<ReceiveResult>;
}

function inbound(overrides: Record<string, unknown> = {}) {
  return {
    connection_id: connectionId,
    channel: 'whatsapp',
    from: phone,
    body: 'Hola',
    provider_message_id: 'provider-1',
    received_at: receivedAt,
    ...overrides,
  };
}

let connectionId: string;
let leadId: string;

describe('message.receive', () => {
  let db: Db;

  beforeEach(async () => {
    db = await freshDb();
    ({ leadId, connectionId } = await seedLead(db));
  });

  it('stores the inbound message and emits public ids only', async () => {
    const result = await receive(db, inbound({ from: '+52 55 1234 5678' }));
    expect(result.output.duplicate).toBe(false);

    const [message] = await db.select().from(messages);
    expect(message).toMatchObject({
      id: result.output.message_id,
      accountId: accountA,
      direction: 'inbound',
      body: 'Hola',
      status: 'received',
      providerMessageId: 'provider-1',
      sentBy: integrationActor,
    });
    const [conversation] = await db.select().from(conversations);
    expect(conversation).toMatchObject({
      leadId,
      channel: 'whatsapp',
      leadAddress: phone,
      connectionId,
    });
    expect(conversation?.lastInboundAt?.toISOString()).toBe(receivedAt);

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
    expect(Object.keys(result.events[0]!.data as object).sort()).toEqual([
      'conversation_id',
      'lead_id',
      'message_id',
    ]);
  });

  it('dedups on the provider message id', async () => {
    const first = await receive(db, inbound());
    const second = await receive(db, inbound({ body: 'Hola otra vez' }));

    expect(first.output.duplicate).toBe(false);
    expect(second.output.duplicate).toBe(true);
    expect(second.output.message_id).toBe(first.output.message_id);
    expect(await db.select().from(messages)).toHaveLength(1);
    expect(second.events).toEqual([]);
  });

  it('flags BAJA without changing the assistant state', async () => {
    const result = await receive(db, inbound({ body: 'BAJA' }));

    const [conversation] = await db.select().from(conversations);
    expect(conversation?.optOutRequestedAt?.toISOString()).toBe(receivedAt);
    const [lead] = await db.select().from(leads).where(eq(leads.id, leadId));
    expect(lead?.assistantState).toBe('active');
    expect(result.events.map((event) => event.type)).toEqual([
      'temari.lead.opt_out_requested.v1',
      'temari.message.received.v1',
    ]);
    expect(result.events[0]?.data).toMatchObject({
      lead_id: leadId,
      conversation_id: conversation?.id,
      message_id: result.output.message_id,
    });
    expect(Object.keys(result.events[0]!.data as object).sort()).toEqual([
      'conversation_id',
      'lead_id',
      'message_id',
    ]);
  });

  it('creates a lead with source inbound_message for an unknown sender', async () => {
    const result = await receive(db, inbound({ from: '55 9876 5432' }));

    const [newLead] = await db.select().from(leads).where(ne(leads.id, leadId));
    expect(newLead).toBeDefined();
    expect(result.events.map((event) => event.type)).toEqual([
      'temari.lead.ingested.v1',
      'temari.message.received.v1',
    ]);
    expect(result.events[0]?.data).toMatchObject({
      lead_id: newLead?.id,
      source: 'inbound_message',
    });
    const [inquiry] = await db.select().from(leadInquiries);
    expect(inquiry).toMatchObject({
      leadId: newLead?.id,
      source: 'inbound_message',
      sourceRef: 'provider-1',
    });
    const [conversation] = await db.select().from(conversations);
    expect(conversation).toMatchObject({
      leadId: newLead?.id,
      leadAddress: '+525598765432',
    });
    expect((await db.select().from(messages))[0]?.id).toBe(result.output.message_id);
  });

  it('enforces provider-id dedup with a database unique constraint', async () => {
    await receive(db, inbound());
    const [conversation] = await db.select().from(conversations);

    await expect(withAccount(db, accountA, (tx) => tx.insert(messages).values({
      id: newId(),
      accountId: accountA,
      conversationId: conversation!.id,
      direction: 'inbound',
      body: 'duplicate',
      status: 'received',
      providerMessageId: 'provider-1',
      sentBy: integrationActor,
    }))).rejects.toMatchObject({ cause: { code: '23505' } });
    expect(await db.select().from(messages)).toHaveLength(1);
  });

  it('does not silently create two leads for two first messages from one unknown sender', async () => {
    const unknown = '55 9876 5432';
    const results = await Promise.all([
      receive(db, inbound({
        from: unknown,
        body: 'Hola uno',
        provider_message_id: 'provider-unknown-1',
      })),
      receive(db, inbound({
        from: unknown,
        body: 'Hola dos',
        provider_message_id: 'provider-unknown-2',
      })),
    ]);

    expect(results.map((result) => result.output.duplicate)).toEqual([false, false]);
    expect(new Set(results.map((result) => result.output.message_id)).size).toBe(2);
    const allLeads = await db.select().from(leads);
    expect(allLeads).toHaveLength(2);
    expect(allLeads.filter((lead) => lead.id !== leadId)).toHaveLength(1);
    expect(await db.select().from(messages)).toHaveLength(2);
  });

  it('does not move last_inbound_at backwards', async () => {
    const newer = '2026-12-04T10:00:00.000Z';
    await receive(db, inbound({ received_at: newer }));
    await receive(db, inbound({
      body: 'Hola de nuevo',
      provider_message_id: 'provider-2',
      received_at: receivedAt,
    }));
    const [afterOlder] = await db.select().from(conversations);
    expect(afterOlder?.lastInboundAt?.toISOString()).toBe(newer);

    const newest = '2026-12-04T12:00:00.000Z';
    await receive(db, inbound({ provider_message_id: 'provider-3', received_at: newest }));
    const [afterNewer] = await db.select().from(conversations);
    expect(afterNewer?.lastInboundAt?.toISOString()).toBe(newest);
  });

  it('only flags newer opt-out intents and never moves the intent backwards', async () => {
    const newer = '2026-12-04T10:00:00.000Z';
    const first = await receive(db, inbound({
      body: 'BAJA',
      provider_message_id: 'optout-1',
      received_at: newer,
    }));
    expect(first.events.map((event) => event.type)).toContain('temari.lead.opt_out_requested.v1');

    const older = await receive(db, inbound({
      body: 'STOP',
      provider_message_id: 'optout-2',
      received_at: receivedAt,
    }));
    expect(older.events.map((event) => event.type))
      .not.toContain('temari.lead.opt_out_requested.v1');
    const [afterOlder] = await db.select().from(conversations);
    expect(afterOlder?.optOutRequestedAt?.toISOString()).toBe(newer);

    const newest = '2026-12-05T10:00:00.000Z';
    const third = await receive(db, inbound({
      body: 'ALTO',
      provider_message_id: 'optout-3',
      received_at: newest,
    }));
    expect(third.events.map((event) => event.type)).toContain('temari.lead.opt_out_requested.v1');
    const [afterNewer] = await db.select().from(conversations);
    expect(afterNewer?.optOutRequestedAt?.toISOString()).toBe(newest);
  });

  it('publishes ids only in the public received event', async () => {
    const result = await executeCommand(
      db,
      'message.receive',
      inbound({ body: 'Hola Ana, mi correo es ana@example.com' }),
      context(accountA, integrationActor),
    ) as { message_id: string };
    const [row] = await withAccount(db, accountA, (tx) => tx.select().from(outbox));

    expect(row?.type).toBe('temari.message.received.v1');
    const envelope = JSON.stringify(row?.envelope);
    expect(envelope).not.toContain('Hola Ana');
    expect(envelope).not.toContain(phone);
    expect(envelope).not.toContain('ana@example.com');
    expect((row?.envelope as { data: unknown }).data).toEqual({
      message_id: result.message_id,
      conversation_id: expect.any(String),
      lead_id: leadId,
    });
  });
});
