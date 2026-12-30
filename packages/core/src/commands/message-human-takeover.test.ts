import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  accountA,
  apiKeyActor,
  assistantActor,
  context,
  freshDb,
  operatorActor,
  seedLead,
  userActor,
} from '../conversations/test-support.ts';
import { conversations, leads, messages, outbox } from '../db/schema.ts';
import { newId } from '../ids.ts';
import { executeCommand, type CommandContext } from '../pipeline.ts';

async function setHumanReply(
  db: Awaited<ReturnType<typeof freshDb>>,
  setting: 'stop_assistant' | 'require_stop',
): Promise<void> {
  await executeCommand(db, 'account.human_reply_set', { setting }, {
    ...context(accountA, apiKeyActor),
    scopes: ['connections:write'],
  });
}

let leadCounter = 0;

async function seedInbound(db: Awaited<ReturnType<typeof freshDb>>) {
  leadCounter += 1;
  const leadPhone = `+52551234${String(leadCounter).padStart(4, '0')}`;
  const leadEmail = `lead-${leadCounter}@example.com`;
  const { leadId } = await seedLead(db, { leadPhone, leadEmail });
  const received = await executeCommand(db, 'message.receive', {
    lead_id: leadId,
    body: 'Hola',
    channel: 'chat',
    service: 'whatsapp',
    lead_address: leadPhone,
  }, context(accountA, userActor)) as { conversation_id: string; message_id: string };
  return { leadId, leadEmail, ...received };
}

function human(actor = apiKeyActor): CommandContext {
  return context(accountA, actor);
}

function outboundFrom(db: Awaited<ReturnType<typeof freshDb>>) {
  return db.select().from(messages).then((rows) =>
    rows.filter((row) => row.direction === 'outbound'));
}

async function leadState(db: Awaited<ReturnType<typeof freshDb>>, leadId: string) {
  const [lead] = await db.select().from(leads).where(eq(leads.id, leadId));
  if (!lead) throw new Error('lead not found');
  return lead;
}

function handoffEvents(db: Awaited<ReturnType<typeof freshDb>>) {
  return db.select().from(outbox).where(eq(outbox.type, 'temari.lead.handed_off.v1'));
}

describe('human sends stop the assistant', () => {
  it('message.reply by api_key hands off an active lead in the same transaction and emits the handoff event', async () => {
    const db = await freshDb();
    const { leadId, conversation_id } = await seedInbound(db);
    await db.update(conversations).set({ tags: ['complaint'] })
      .where(eq(conversations.id, conversation_id));

    const sent = await executeCommand(db, 'message.reply', {
      lead_id: leadId, body: 'Te atiendo yo',
    }, human()) as { message_id: string };

    const [stored] = await db.select().from(messages).where(eq(messages.id, sent.message_id));
    expect(stored).toMatchObject({ body: 'Te atiendo yo', category: null, direction: 'outbound' });
    expect((await leadState(db, leadId)).assistantState).toBe('handoff');
    const [session] = await db.select().from(conversations)
      .where(eq(conversations.id, conversation_id));
    expect(session?.listening).toBe(true);
    expect(session?.handoffNote).toBeNull();
    const events = await handoffEvents(db);
    expect(events).toHaveLength(1);
    expect(events[0]?.envelope.data).toEqual({
      lead_id: leadId,
      ref_source: null,
      ref_id: null,
      reason: 'human replied',
      note: null,
      repeat: false,
      tags: ['complaint'],
      open_questions: [],
    });
    expect(await outboundFrom(db)).toHaveLength(1);
  });

  it('a human send that stops the assistant delivers the open questions with the handoff', async () => {
    const db = await freshDb();
    const { leadId, message_id: messageId } = await seedInbound(db);
    const question = await executeCommand(db, 'lead.question_save', {
      lead_id: leadId, message_id: messageId, missing: 'Precio final del contrato',
    }, human()) as { question_id: string };

    await executeCommand(db, 'message.reply', { lead_id: leadId, body: 'Te atiendo yo' }, human());

    const [event] = await handoffEvents(db);
    expect(event?.envelope.data).toMatchObject({
      open_questions: [{ question_id: question.question_id, message_id: messageId, missing: 'Precio final del contrato' }],
    });
  });

  it('message.send_email by operator hands off an active lead and sends no handoff_message', async () => {
    const db = await freshDb();
    await executeCommand(db, 'assistant_config.create', {
      knobs: {
        handoff_message_mode: 'always',
        handoff_message: 'No debe enviarse.',
        after_handoff: 'off',
      },
    }, { ...context(accountA, apiKeyActor), scopes: ['connections:write'] });
    const { leadId } = await seedInbound(db);

    await executeCommand(db, 'message.send_email', {
      lead_id: leadId, subject: 'Ficha', body: 'Aquí tienes la ficha.',
    }, human(operatorActor));

    const outbound = await outboundFrom(db);
    expect(outbound).toHaveLength(1);
    expect(outbound[0]).toMatchObject({ channel: 'email', body: 'Aquí tienes la ficha.' });
    expect(outbound.map((message) => message.body)).not.toContain('No debe enviarse.');
    expect((await leadState(db, leadId)).assistantState).toBe('handoff');
    const [session] = await db.select().from(conversations)
      .where(eq(conversations.leadId, leadId));
    expect(session?.listening).toBe(false);
    const events = await handoffEvents(db);
    expect(events).toHaveLength(1);
    expect(events[0]?.envelope.data).toMatchObject({ reason: 'human replied' });
  });

  it('uses the pinned after_handoff knob for listening on a human handoff', async () => {
    const db = await freshDb();
    await executeCommand(db, 'assistant_config.create', {
      knobs: { after_handoff: 'off' },
    }, { ...context(accountA, apiKeyActor), scopes: ['connections:write'] });
    const { leadId } = await seedInbound(db);

    await executeCommand(db, 'message.reply', { lead_id: leadId, body: 'Hola' }, human());

    const [session] = await db.select().from(conversations)
      .where(eq(conversations.leadId, leadId));
    expect(session?.listening).toBe(false);
  });

  it('require_stop refuses a human reply and email with assistant_active writing nothing', async () => {
    const db = await freshDb();
    await setHumanReply(db, 'require_stop');
    const { leadId } = await seedInbound(db);
    const before = (await db.select().from(outbox)).length;

    await expect(executeCommand(db, 'message.reply', {
      lead_id: leadId, body: 'Te atiendo yo',
    }, human())).rejects.toMatchObject({ code: 'conflict', message: 'assistant_active' });
    await expect(executeCommand(db, 'message.send_email', {
      lead_id: leadId, subject: 'Ficha', body: 'Contenido',
    }, human(operatorActor))).rejects.toMatchObject({ code: 'conflict', message: 'assistant_active' });

    expect((await leadState(db, leadId)).assistantState).toBe('active');
    expect(await outboundFrom(db)).toEqual([]);
    expect(await db.select().from(outbox)).toHaveLength(before);
  });

  it('leaves handoff, paused and opted_out leads unchanged for human sends', async () => {
    const db = await freshDb();
    const handoff = await seedInbound(db);
    await executeCommand(db, 'lead.handoff', {
      lead_id: handoff.leadId, reason: 'pide persona',
    }, context(accountA, apiKeyActor));
    await executeCommand(db, 'message.reply', {
      lead_id: handoff.leadId, body: 'Sigo yo',
    }, human());
    expect((await leadState(db, handoff.leadId)).assistantState).toBe('handoff');
    expect(await handoffEvents(db)).toHaveLength(1);

    await setHumanReply(db, 'require_stop');
    const paused = await seedInbound(db);
    await db.update(leads).set({ assistantState: 'paused' }).where(eq(leads.id, paused.leadId));
    await executeCommand(db, 'message.reply', {
      lead_id: paused.leadId, body: 'Mensaje humano',
    }, human());
    expect((await leadState(db, paused.leadId)).assistantState).toBe('paused');

    const opted = await seedInbound(db);
    await db.update(leads).set({ assistantState: 'opted_out' }).where(eq(leads.id, opted.leadId));
    await expect(executeCommand(db, 'message.reply', {
      lead_id: opted.leadId, body: 'Mensaje humano',
    }, human())).rejects.toMatchObject({ code: 'forbidden' });
    expect((await leadState(db, opted.leadId)).assistantState).toBe('opted_out');
  });

  it('a refused send (body cap, channel mismatch, opt-out) does not stop the assistant', async () => {
    const db = await freshDb();
    const capped = await seedInbound(db);
    await db.update(conversations)
      .set({ meta: { max_body_chars: 5 } })
      .where(eq(conversations.id, capped.conversation_id));
    await expect(executeCommand(db, 'message.reply', {
      lead_id: capped.leadId, body: 'Demasiado largo',
    }, human())).rejects.toMatchObject({ code: 'invalid_input' });
    expect((await leadState(db, capped.leadId)).assistantState).toBe('active');

    const mismatched = await seedInbound(db);
    await executeCommand(db, 'message.receive', {
      lead_id: mismatched.leadId,
      body: 'Ahora por correo',
      channel: 'email',
      lead_address: 'ana@example.com',
    }, context(accountA, userActor));
    await expect(executeCommand(db, 'message.reply', {
      lead_id: mismatched.leadId, body: 'Hola', channel: 'chat',
    }, human())).rejects.toMatchObject({ code: 'invalid_input' });
    expect((await leadState(db, mismatched.leadId)).assistantState).toBe('active');

    const opted = await seedInbound(db);
    await executeCommand(db, 'lead.opt_out', {
      lead_id: opted.leadId, reason: 'pide baja',
    }, human());
    await expect(executeCommand(db, 'message.reply', {
      lead_id: opted.leadId, body: 'Hola',
    }, human())).rejects.toMatchObject({ code: 'forbidden' });
    expect((await leadState(db, opted.leadId)).assistantState).toBe('opted_out');
    // Only the explicit human opt_out emits a handoff-free opted_out state.
    const handoffs = await handoffEvents(db);
    expect(handoffs.filter((row) =>
      (row.envelope.data as { lead_id: string }).lead_id === opted.leadId)).toEqual([]);
  });

  it('replaying a human send with the same idempotency key stores one message and one handoff', async () => {
    const db = await freshDb();
    const { leadId } = await seedInbound(db);
    const ctx = { ...human(), idempotencyKey: 'human-send-1' };

    const first = await executeCommand(db, 'message.reply', {
      lead_id: leadId, body: 'Te atiendo yo',
    }, ctx) as { message_id: string };
    const second = await executeCommand(db, 'message.reply', {
      lead_id: leadId, body: 'Te atiendo yo',
    }, ctx) as { message_id: string };

    expect(second.message_id).toBe(first.message_id);
    expect(await outboundFrom(db)).toHaveLength(1);
    expect(await handoffEvents(db)).toHaveLength(1);
  });

  it('a second human send after the automatic handoff emits no second handoff', async () => {
    const db = await freshDb();
    const { leadId } = await seedInbound(db);

    await executeCommand(db, 'message.reply', {
      lead_id: leadId, body: 'Yo te atiendo',
    }, human());
    await executeCommand(db, 'message.reply', {
      lead_id: leadId, body: 'Sigo contigo',
    }, human());

    expect((await leadState(db, leadId)).assistantState).toBe('handoff');
    expect(await outboundFrom(db)).toHaveLength(2);
    expect(await handoffEvents(db)).toHaveLength(1);
  });

  it('a send_email refused for no_email does not stop the assistant', async () => {
    const db = await freshDb();
    const leadPhone = '+525512349999';
    const { leadId } = await seedLead(db, { leadPhone, leadEmail: null });
    await executeCommand(db, 'message.receive', {
      lead_id: leadId,
      body: 'Hola',
      channel: 'chat',
      service: 'whatsapp',
      lead_address: leadPhone,
    }, context(accountA, userActor));

    await expect(executeCommand(db, 'message.send_email', {
      lead_id: leadId, subject: 'Ficha', body: 'Contenido',
    }, human(operatorActor))).rejects.toMatchObject({ code: 'invalid_input', message: 'no_email' });

    expect((await leadState(db, leadId)).assistantState).toBe('active');
    expect(await handoffEvents(db)).toEqual([]);
  });

  it('message.log, message.delivery and message.receive do not stop the assistant', async () => {
    const db = await freshDb();
    const { leadId } = await seedInbound(db);
    const reply = await executeCommand(db, 'message.reply', {
      lead_id: leadId, body: 'Respuesta del asistente',
    }, context(accountA, assistantActor)) as { message_id: string };

    await executeCommand(db, 'message.log', {
      lead_id: leadId,
      direction: 'outbound',
      channel: 'email',
      body: 'Correo enviado afuera',
      occurred_at: new Date().toISOString(),
    }, human());
    await executeCommand(db, 'message.delivery', {
      message_id: reply.message_id,
      status: 'sent',
    }, human());
    await executeCommand(db, 'message.receive', {
      lead_id: leadId, body: 'Otro mensaje', channel: 'chat', service: 'whatsapp',
    }, human());

    expect((await leadState(db, leadId)).assistantState).toBe('active');
    expect(await handoffEvents(db)).toEqual([]);
  });
});
