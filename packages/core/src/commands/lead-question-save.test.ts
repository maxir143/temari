import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  accountA,
  accountB,
  assistantActor,
  context,
  freshDb,
  integrationActor,
  operatorActor,
  seedLead,
  userActor,
} from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { leadQuestions, leads, outbox, properties } from '../db/schema.ts';
import { newId } from '../ids.ts';
import { executeCommand } from '../pipeline.ts';
import { executeQuery } from '../queries/pipeline.ts';

async function seedProperty(db: Db, accountId = accountA, name = 'Casa Roble') {
  const propertyId = newId();
  await db.insert(properties).values({
    id: propertyId, accountId, kind: 'house', subtype: 'detached', name, active: true,
  });
  return propertyId;
}

async function receive(db: Db, leadId: string, body: string, accountId = accountA) {
  return executeCommand(
    db,
    'message.receive',
    { lead_id: leadId, body, channel: 'chat' },
    context(accountId, userActor),
  ) as Promise<{ message_id: string; conversation_id: string }>;
}

function ask(
  db: Db,
  input: { lead_id: string; message_id: string; property_id?: string | null; missing: string },
  ctx = context(accountA, operatorActor),
) {
  return executeCommand(db, 'lead.question_save', input, ctx) as Promise<{
    question_id: string; status: 'saved' | 'repeated';
  }>;
}

async function questionEvents(db: Db) {
  const rows = await db.select().from(outbox);
  return rows.filter((row) => row.type === 'temari.lead.question_saved.v1');
}

async function setup(db: Db) {
  const { leadId } = await seedLead(db);
  const { message_id: messageId } = await receive(db, leadId, 'Hola, ¿tienen mascotas permitidas?');
  return { leadId, messageId };
}

describe('lead.question_save', () => {
  it('saves the question, emits temari.lead.question_saved.v1 and reads it back in lead.get', async () => {
    const db = await freshDb();
    const { leadId, messageId } = await setup(db);
    const propertyId = await seedProperty(db);

    const saved = await ask(db, {
      lead_id: leadId,
      message_id: messageId,
      property_id: propertyId,
      missing: 'Fecha de entrega del departamento',
    });
    expect(saved).toEqual({ question_id: saved.question_id, status: 'saved' });

    const rows = await db.select().from(leadQuestions);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: saved.question_id,
      leadId,
      messageId,
      propertyId,
      missing: 'Fecha de entrega del departamento',
    });

    const events = await questionEvents(db);
    expect(events).toHaveLength(1);
    expect(events[0]?.envelope).toMatchObject({
      subject: `lead/${leadId}`,
      data: {
        lead_id: leadId,
        question_id: saved.question_id,
        conversation_id: rows[0]!.conversationId,
        message_id: messageId,
        property_id: propertyId,
        missing: 'Fecha de entrega del departamento',
      },
    });

    const lead = await executeQuery(db, 'lead.get', { lead_id: leadId }, context(accountA)) as {
      questions: Array<{ question_id: string; message_id: string; property_id: string | null; missing: string }>;
    };
    expect(lead.questions).toEqual([{
      question_id: saved.question_id,
      message_id: messageId,
      property_id: propertyId,
      missing: 'Fecha de entrega del departamento',
      created_at: expect.any(String),
      answer: null,
      answered_at: null,
      handed_off_at: null,
    }]);
  });

  it('returns the stored id for repeated words, writing and emitting nothing', async () => {
    const db = await freshDb();
    const { leadId, messageId } = await setup(db);
    const first = await ask(db, { lead_id: leadId, message_id: messageId, missing: 'Fecha de entrega del departamento' });

    const again = await ask(db, { lead_id: leadId, message_id: messageId, missing: 'FECHA de entrégà del Departamento' });

    expect(again).toEqual({ question_id: first.question_id, status: 'repeated' });
    expect(await db.select().from(leadQuestions)).toHaveLength(1);
    expect(await questionEvents(db)).toHaveLength(1);
  });

  it('saves the same words again when the property differs, and treats null as its own property', async () => {
    const db = await freshDb();
    const { leadId, messageId } = await setup(db);
    const propertyId = await seedProperty(db);
    await ask(db, { lead_id: leadId, message_id: messageId, missing: 'Fecha de entrega del departamento' });

    const other = await ask(db, {
      lead_id: leadId, message_id: messageId, property_id: propertyId, missing: 'Fecha de entrega del departamento',
    });
    expect(other.status).toBe('saved');

    const nullAgain = await ask(db, {
      lead_id: leadId, message_id: messageId, property_id: null, missing: 'Fecha de entrega del departamento',
    });
    expect(nullAgain.status).toBe('repeated');
    expect(await db.select().from(leadQuestions)).toHaveLength(2);
    expect(await questionEvents(db)).toHaveLength(2);
  });

  it('saves a delivered unanswered question again, and keeps delivered answered ones repeated', async () => {
    const db = await freshDb();
    const { leadId, messageId } = await setup(db);
    const asked = await ask(db, { lead_id: leadId, message_id: messageId, missing: 'Fecha de entrega del departamento' });
    const answered = await ask(db, { lead_id: leadId, message_id: messageId, missing: 'Mascotas permitidas en el edificio' });
    await executeCommand(db, 'lead.question_answer', {
      question_id: answered.question_id, answer: 'Sí, perros pequeños.',
    }, context(accountA, operatorActor));
    await executeCommand(db, 'lead.handoff', {
      lead_id: leadId, reason: 'cliente pide agente',
    }, context(accountA, assistantActor));

    const again = await ask(db, { lead_id: leadId, message_id: messageId, missing: 'Fecha de entrega del departamento' });
    expect(again.status).toBe('saved');
    expect(again.question_id).not.toBe(asked.question_id);
    expect(await ask(db, { lead_id: leadId, message_id: messageId, missing: 'Mascotas permitidas en el edificio' }))
      .toEqual({ question_id: answered.question_id, status: 'repeated' });
    expect(await db.select().from(leadQuestions)).toHaveLength(3);
  });

  it('saves a question with different words as new', async () => {
    const db = await freshDb();
    const { leadId, messageId } = await setup(db);
    await ask(db, { lead_id: leadId, message_id: messageId, missing: 'Fecha de entrega del departamento' });

    const other = await ask(db, { lead_id: leadId, message_id: messageId, missing: 'Mascotas permitidas en el edificio' });

    expect(other.status).toBe('saved');
    expect(await db.select().from(leadQuestions)).toHaveLength(2);
  });

  it('refuses a message that is not an inbound message of this lead, and a foreign property', async () => {
    const db = await freshDb();
    const { leadId, messageId } = await setup(db);
    const other = await seedLead(db, { leadPhone: '+525512345999', leadEmail: null });
    const otherMessage = await receive(db, other.leadId, 'Hola, ¿cuánto cuesta?');
    const foreignProperty = await seedProperty(db, accountB, 'Ajena');

    await expect(ask(db, { lead_id: leadId, message_id: otherMessage.message_id, missing: 'Precio final' }))
      .rejects.toMatchObject({ code: 'invalid_input', message: 'message not found' });
    await expect(ask(db, { lead_id: leadId, message_id: newId(), missing: 'Precio final' }))
      .rejects.toMatchObject({ code: 'invalid_input', message: 'message not found' });
    await expect(ask(db, {
      lead_id: leadId, message_id: messageId, property_id: foreignProperty, missing: 'Precio final',
    })).rejects.toMatchObject({ code: 'invalid_input', message: 'property not found' });
    expect(await db.select().from(leadQuestions)).toEqual([]);
  });

  it('refuses an outbound message of the lead as not found', async () => {
    const db = await freshDb();
    const { leadId, messageId } = await setup(db);
    const reply = await executeCommand(db, 'message.reply', {
      lead_id: leadId, body: 'Con gusto lo confirmamos con el equipo.',
    }, context(accountA, userActor)) as { message_id: string };
    expect(reply.message_id).not.toBe(messageId);

    await expect(ask(db, { lead_id: leadId, message_id: reply.message_id, missing: 'Precio final' }))
      .rejects.toMatchObject({ code: 'invalid_input', message: 'message not found' });
  });

  it('accepts the assistant on a handoff lead and refuses it on paused, opted out, trashed or discarded leads', async () => {
    const db = await freshDb();
    const { leadId, messageId } = await setup(db);
    const assistant = context(accountA, assistantActor);

    await db.update(leads).set({ assistantState: 'handoff' }).where(eq(leads.id, leadId));
    await expect(ask(db, { lead_id: leadId, message_id: messageId, missing: 'Precio final' }, assistant))
      .resolves.toMatchObject({ status: 'saved' });

    for (const assistantState of ['paused', 'opted_out']) {
      await db.update(leads).set({ assistantState }).where(eq(leads.id, leadId));
      await expect(ask(db, { lead_id: leadId, message_id: messageId, missing: 'Mascotas' }, assistant))
        .rejects.toMatchObject({ code: 'forbidden' });
    }
    await db.update(leads).set({ assistantState: 'active' }).where(eq(leads.id, leadId));
    for (const stage of ['trash', 'discarded']) {
      await db.update(leads).set({ stage }).where(eq(leads.id, leadId));
      await expect(ask(db, { lead_id: leadId, message_id: messageId, missing: 'Mascotas' }, assistant))
        .rejects.toMatchObject({ code: 'invalid_input' });
    }
  });

  it('refuses actors outside api_key, operator and assistant', async () => {
    const db = await freshDb();
    const { leadId, messageId } = await setup(db);

    await expect(ask(db, { lead_id: leadId, message_id: messageId, missing: 'Precio final' },
      context(accountA, integrationActor))).rejects.toMatchObject({ code: 'forbidden' });
    await expect(ask(db, { lead_id: leadId, message_id: messageId, missing: 'Precio final' },
      context(accountB))).rejects.toMatchObject({ code: 'invalid_input', message: 'lead not found' });
  });
});
