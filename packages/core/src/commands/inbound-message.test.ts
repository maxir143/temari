import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  accountA,
  context,
  freshDb,
  phone,
  seedLead,
  systemActor,
  userActor,
} from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { conversations, inboundRecords, leadContacts, leads, messages, outbox } from '../db/schema.ts';
import { executeCommand } from '../pipeline.ts';

const system = () => context(accountA, systemActor);

/** The neutral shape the worker's mapper produces from a whatsapp payload. */
function whatsappMessage(input: {
  from?: string;
  body?: string;
  refId?: string;
  transportRef?: string;
}) {
  return {
    channel: 'whatsapp' as const,
    from_address: input.from ?? phone,
    body: input.body ?? 'Hola, ¿sigue disponible?',
    ref_source: 'whatsapp' as const,
    ref_id: input.refId ?? 'wamid_1',
    ...(input.transportRef ? { transport_ref: input.transportRef } : {}),
  };
}

async function acceptInbound(db: Db, connectionId: string) {
  return executeCommand(db, 'inbound.accept', {
    connection_id: connectionId,
    payload: { from: phone, text: { body: 'Hola' }, id: 'wamid_1' },
  }, system()) as Promise<{ inbound_record_id: string }>;
}

async function loadInbound(db: Db, inboundRecordId: string) {
  return executeCommand(db, 'inbound.load', { inbound_record_id: inboundRecordId }, system()) as Promise<{
    status: string;
    lead_id: string;
  }>;
}

async function sessionOf(db: Db, leadId: string) {
  const [row] = await db.select().from(conversations).where(eq(conversations.leadId, leadId));
  return row;
}

describe('inbound conversation message', () => {
  it('stores the message on the sender’s existing lead and keeps the thread on the session', async () => {
    const db = await freshDb();
    const { leadId, connectionId } = await seedLead(db, { connectionSource: 'whatsapp' });
    const accepted = await acceptInbound(db, connectionId);
    await executeCommand(db, 'inbound.transform', {
      inbound_record_id: accepted.inbound_record_id,
      message: whatsappMessage({ transportRef: 'wa_thread_1' }),
    }, system());

    const loaded = await loadInbound(db, accepted.inbound_record_id);

    expect(loaded).toMatchObject({ status: 'loaded', lead_id: leadId });
    const [message] = await db.select().from(messages);
    expect(message).toMatchObject({
      direction: 'inbound',
      channel: 'whatsapp',
      body: 'Hola, ¿sigue disponible?',
      refSource: 'whatsapp',
      refId: 'wamid_1',
    });
    const session = await sessionOf(db, leadId);
    expect(session?.channel).toBe('whatsapp');
    expect(session?.connectionId).toBe(connectionId);
    expect(session?.leadAddress).toBe(phone);
    expect(session?.meta.transport).toEqual({
      whatsapp: { connection_id: connectionId, address: phone, transport_ref: 'wa_thread_1' },
    });
    const [record] = await db.select().from(inboundRecords);
    expect(record).toMatchObject({ status: 'loaded', leadId });
    const types = (await db.select().from(outbox)).map((row) => row.type);
    expect(types).toContain('temari.message.received.v1');
    expect(types).not.toContain('temari.lead.ingested.v1');
  });

  it('ingests the lead first when no contact owns the address', async () => {
    const db = await freshDb();
    const { connectionId } = await seedLead(db, { connectionSource: 'whatsapp' });
    const stranger = '+525599887766';
    const accepted = await acceptInbound(db, connectionId);
    await executeCommand(db, 'inbound.transform', {
      inbound_record_id: accepted.inbound_record_id,
      message: whatsappMessage({ from: stranger }),
    }, system());

    const loaded = await loadInbound(db, accepted.inbound_record_id);

    expect(loaded.status).toBe('loaded');
    const storedLeads = await db.select().from(leads);
    expect(storedLeads).toHaveLength(2);
    const created = storedLeads.find((lead) => lead.id !== loaded.lead_id);
    expect(created).toBeDefined();
    const [contact] = await db.select().from(leadContacts).where(and(
      eq(leadContacts.leadId, loaded.lead_id),
      eq(leadContacts.kind, 'phone'),
    ));
    expect(contact?.value).toBe(stranger);
    const [message] = await db.select().from(messages);
    expect(message).toMatchObject({ channel: 'whatsapp', conversationId: expect.any(String) });
    const types = (await db.select().from(outbox)).map((row) => row.type);
    expect(types).toContain('temari.lead.ingested.v1');
    expect(types).toContain('temari.message.received.v1');
  });

  it('stores a retried transport delivery once', async () => {
    const db = await freshDb();
    const { leadId, connectionId } = await seedLead(db, { connectionSource: 'whatsapp' });
    const input = {
      lead_id: leadId,
      body: 'Hola',
      channel: 'whatsapp' as const,
      connection_id: connectionId,
      ref_source: 'whatsapp',
      ref_id: 'wamid_retry',
    };

    const first = await executeCommand(db, 'message.receive', input, context(accountA, userActor)) as { message_id: string };
    const second = await executeCommand(db, 'message.receive', input, context(accountA, userActor)) as { message_id: string };

    expect(second.message_id).toBe(first.message_id);
    expect(await db.select().from(messages)).toHaveLength(1);
  });
});
