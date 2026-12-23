import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  accountA,
  apiKeyActor,
  assistantActor,
  context,
  email,
  freshDb,
  phone,
  seedLead,
  userActor,
} from '../conversations/test-support.ts';
import { leadContacts, messages, outbox } from '../db/schema.ts';
import { executeCommand } from '../pipeline.ts';

describe('message.send_email', () => {
  it('queues an email on a chat session with a whatsapp service and asks the host to deliver it', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Hola', channel: 'chat', service: 'whatsapp', lead_address: phone },
      context(accountA, userActor),
    );

    const sent = await executeCommand(
      db,
      'message.send_email',
      { lead_id: leadId, subject: 'Ficha del departamento', body: 'Aquí tienes la ficha.' },
      context(accountA, assistantActor),
    ) as { message_id: string; conversation_id: string };

    const [stored] = await db.select().from(messages).where(eq(messages.id, sent.message_id));
    expect(stored).toMatchObject({
      direction: 'outbound',
      channel: 'email',
      status: 'queued',
      category: 'email',
      meta: { subject: 'Ficha del departamento' },
    });
    const requested = (await db.select().from(outbox))
      .filter((row) => row.type === 'temari.message.delivery_requested.v1');
    expect(requested).toHaveLength(1);
    expect(requested[0]?.envelope.data).toMatchObject({
      message_id: sent.message_id,
      conversation_id: sent.conversation_id,
      channel: 'email',
      address: email,
      transport_ref: null,
      subject: 'Ficha del departamento',
      category: 'email',
      activity_id: null,
    });
  });

  it('stores no category for a human email even when automation is present', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    const sent = await executeCommand(
      db,
      'message.send_email',
      { lead_id: leadId, subject: 'Ficha', body: 'Contenido' },
      {
        ...context(accountA, apiKeyActor),
        automation: { category: 'rebook' },
      },
    ) as { message_id: string };

    const [stored] = await db.select().from(messages).where(eq(messages.id, sent.message_id));
    expect(stored?.category).toBeNull();
    const requested = (await db.select().from(outbox))
      .filter((row) => row.type === 'temari.message.delivery_requested.v1');
    expect(requested).toHaveLength(1);
    expect(requested[0]?.envelope.data).toMatchObject({
      message_id: sent.message_id,
      category: null,
      activity_id: null,
    });
  });

  it('prefers the primary email over an older non-primary one', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await db.insert(leadContacts).values({
      id: '018f0000-0000-7000-8000-000000000777',
      accountId: accountA,
      leadId,
      kind: 'email',
      value: 'viejo@example.com',
      isPrimary: false,
      createdAt: new Date(Date.now() - 60_000),
    });

    const sent = await executeCommand(
      db,
      'message.send_email',
      { lead_id: leadId, subject: 'Ficha', body: 'Contenido' },
      context(accountA, assistantActor),
    ) as { message_id: string };

    const requested = (await db.select().from(outbox))
      .filter((row) => row.type === 'temari.message.delivery_requested.v1');
    expect(requested).toHaveLength(1);
    expect(requested[0]?.envelope.data).toMatchObject({
      message_id: sent.message_id,
      address: email,
    });
  });

  it('uses the most recently used email route when two email services exist', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await executeCommand(
      db,
      'message.receive',
      {
        lead_id: leadId,
        body: 'Hola por zoho',
        channel: 'email',
        service: 'zoho',
        lead_address: 'uno@example.com',
        transport_ref: 'zoho-thread-1',
      },
      context(accountA, userActor),
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    await executeCommand(
      db,
      'message.receive',
      {
        lead_id: leadId,
        body: 'Hola por gmail',
        channel: 'email',
        service: 'gmail',
        lead_address: 'dos@example.com',
        transport_ref: 'gmail-thread-1',
      },
      context(accountA, userActor),
    );

    const sent = await executeCommand(
      db,
      'message.send_email',
      { lead_id: leadId, subject: 'Ficha', body: 'Contenido' },
      context(accountA, assistantActor),
    ) as { message_id: string };

    const requested = (await db.select().from(outbox))
      .filter((row) => row.type === 'temari.message.delivery_requested.v1');
    expect(requested).toHaveLength(1);
    expect(requested[0]?.envelope.data).toMatchObject({
      message_id: sent.message_id,
      channel: 'email',
      service: 'gmail',
      address: 'dos@example.com',
      transport_ref: 'gmail-thread-1',
    });
  });

  it('refuses a lead with no email address with invalid_input no_email', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db, { leadEmail: null });

    await expect(executeCommand(
      db,
      'message.send_email',
      { lead_id: leadId, subject: 'Ficha', body: 'Contenido' },
      context(accountA, assistantActor),
    )).rejects.toMatchObject({ code: 'invalid_input', message: 'no_email' });
  });

  it('refuses an opted-out lead', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db, { assistantState: 'opted_out' });

    await expect(executeCommand(
      db,
      'message.send_email',
      { lead_id: leadId, subject: 'Ficha', body: 'Contenido' },
      context(accountA, assistantActor),
    )).rejects.toMatchObject({ code: 'forbidden', message: 'lead opted out' });
  });

  it('withholds an automated email past reply_until and stores no message', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const replyUntil = new Date(Date.now() - 60_000).toISOString();
    const received = await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Hola', channel: 'chat', service: 'whatsapp', lead_address: phone, reply_until: replyUntil },
      context(accountA, userActor),
    ) as { conversation_id: string };

    const sent = await executeCommand(
      db,
      'message.send_email',
      { lead_id: leadId, subject: 'Ficha', body: 'Contenido del correo' },
      context(accountA, assistantActor),
    );

    expect(sent).toEqual({ conversation_id: received.conversation_id, withheld: true });
    const outbound = (await db.select().from(messages))
      .filter((message) => message.direction === 'outbound');
    expect(outbound).toEqual([]);
    const withheld = await db.select().from(outbox)
      .where(eq(outbox.type, 'temari.message.withheld.v1'));
    expect(withheld).toHaveLength(1);
    expect(withheld[0]?.envelope.data).toMatchObject({
      lead_id: leadId,
      reason: 'window_closed',
      reply_until: replyUntil,
      body: 'Contenido del correo',
      attachments: [],
      channel: 'email',
      category: 'email',
      activity_id: null,
    });
  });
});
