import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  accountA,
  accountB,
  assistantActor,
  context,
  freshDb,
  operatorActor,
  seedLead,
  userActor,
} from '../conversations/test-support.ts';
import { loadAssistantContext } from '../assistant/context.ts';
import type { Db } from '../db/client.ts';
import { leadQuestions, outbox, properties } from '../db/schema.ts';
import { newId } from '../ids.ts';
import { executeCommand } from '../pipeline.ts';
import { executeQuery } from '../queries/pipeline.ts';

async function seedProperty(db: Db, name: string, accountId = accountA) {
  const propertyId = newId();
  await db.insert(properties).values({
    id: propertyId, accountId, kind: 'house', subtype: 'detached', name, active: true,
  });
  return propertyId;
}

async function receive(db: Db, leadId: string, body: string) {
  return executeCommand(
    db,
    'message.receive',
    { lead_id: leadId, body, channel: 'chat' },
    context(accountA, userActor),
  ) as Promise<{ message_id: string }>;
}

async function ask(db: Db, leadId: string, messageId: string, missing: string, propertyId: string | null = null) {
  return executeCommand(db, 'lead.question_save', {
    lead_id: leadId, message_id: messageId, property_id: propertyId, missing,
  }, context(accountA, operatorActor)) as Promise<{ question_id: string }>;
}

function answer(db: Db, questionId: string, text: string, ctx = context(accountA, operatorActor)) {
  return executeCommand(db, 'lead.question_answer', {
    question_id: questionId, answer: text,
  }, ctx) as Promise<{ question_id: string; status: 'saved' | 'unchanged' }>;
}

async function answerEvents(db: Db) {
  const rows = await db.select().from(outbox);
  return rows.filter((row) => row.type === 'temari.lead.question_answered.v1');
}

async function setup(db: Db) {
  const { leadId } = await seedLead(db);
  const { message_id: messageId } = await receive(db, leadId, 'Do you allow pets? ¿Aceptan mascotas?');
  const { question_id: questionId } = await ask(db, leadId, messageId, 'Pet policy for the building');
  return { leadId, messageId, questionId };
}

describe('lead.question_answer', () => {
  it('stores the answer, emits temari.lead.question_answered.v1 without the text, and shows it in lead.get', async () => {
    const db = await freshDb();
    const { leadId, questionId } = await setup(db);

    const saved = await answer(db, questionId, '  Yes, pets up to 15 kg are allowed.  ');
    expect(saved).toEqual({ question_id: questionId, status: 'saved' });

    const [row] = await db.select().from(leadQuestions).where(eq(leadQuestions.id, questionId));
    expect(row).toMatchObject({ answer: 'Yes, pets up to 15 kg are allowed.' });
    expect(row?.answeredAt).toBeInstanceOf(Date);

    const events = await answerEvents(db);
    expect(events).toHaveLength(1);
    expect(events[0]?.envelope).toMatchObject({
      subject: `lead/${leadId}`,
      data: {
        lead_id: leadId,
        ref_source: null,
        ref_id: null,
        question_id: questionId,
        property_id: null,
      },
    });
    expect(JSON.stringify(events[0]?.envelope)).not.toContain('15 kg');

    const lead = await executeQuery(db, 'lead.get', { lead_id: leadId }, context(accountA)) as {
      questions: Array<{ question_id: string; answer: string | null; answered_at: string | null }>;
    };
    expect(lead.questions[0]).toMatchObject({
      question_id: questionId,
      answer: 'Yes, pets up to 15 kg are allowed.',
      answered_at: expect.any(String),
    });
  });

  it('replaces an earlier answer and emits again', async () => {
    const db = await freshDb();
    const { questionId } = await setup(db);
    await answer(db, questionId, 'Sí, perros hasta 10 kg.');

    const replaced = await answer(db, questionId, 'Sí, perros y gatos sin límite de peso.');
    expect(replaced.status).toBe('saved');

    const [row] = await db.select().from(leadQuestions).where(eq(leadQuestions.id, questionId));
    expect(row?.answer).toBe('Sí, perros y gatos sin límite de peso.');
    expect(await answerEvents(db)).toHaveLength(2);
  });

  it('answers unchanged for the same text, writing and emitting nothing', async () => {
    const db = await freshDb();
    const { questionId } = await setup(db);
    await answer(db, questionId, 'Yes, pets are allowed.');
    const [before] = await db.select().from(leadQuestions).where(eq(leadQuestions.id, questionId));

    const again = await answer(db, questionId, 'Yes, pets are allowed.');
    expect(again).toEqual({ question_id: questionId, status: 'unchanged' });

    const [after] = await db.select().from(leadQuestions).where(eq(leadQuestions.id, questionId));
    expect(after?.answeredAt?.getTime()).toBe(before?.answeredAt?.getTime());
    expect(await answerEvents(db)).toHaveLength(1);
  });

  it('refuses the assistant actor', async () => {
    const db = await freshDb();
    const { questionId } = await setup(db);
    await expect(answer(db, questionId, 'Yes.', context(accountA, assistantActor)))
      .rejects.toMatchObject({ code: 'forbidden' });
    const [row] = await db.select().from(leadQuestions).where(eq(leadQuestions.id, questionId));
    expect(row?.answer).toBeNull();
  });

  it('refuses a question of another account and an unknown question as not found', async () => {
    const db = await freshDb();
    const { questionId } = await setup(db);
    await expect(answer(db, questionId, 'Yes.', context(accountB, operatorActor)))
      .rejects.toMatchObject({ code: 'invalid_input', message: 'question not found' });
    await expect(answer(db, newId(), 'Yes.'))
      .rejects.toMatchObject({ code: 'invalid_input', message: 'question not found' });
  });

  it('accepts an answer on a trashed lead, since it sends nothing', async () => {
    const db = await freshDb();
    const { leadId, questionId } = await setup(db);
    await executeCommand(db, 'lead.trash', {
      lead_id: leadId, reason: 'Duplicate of another inquiry',
    }, context(accountA, operatorActor));

    const saved = await answer(db, questionId, 'Yes, pets are allowed.');
    expect(saved.status).toBe('saved');
  });

  it('moves the answer with the question when leads merge', async () => {
    const db = await freshDb();
    const survivor = await seedLead(db, { leadPhone: '+525511112222', leadEmail: null });
    const merged = await seedLead(db, { leadPhone: '+525533334444', leadEmail: null });
    const { message_id: messageId } = await receive(db, merged.leadId, 'Hay estacionamiento?');
    const { question_id: questionId } = await ask(db, merged.leadId, messageId, 'Cajones de estacionamiento');
    await answer(db, questionId, 'Sí, dos cajones por departamento.');

    await executeCommand(db, 'lead.merge', {
      lead_id: survivor.leadId,
      merged_lead_id: merged.leadId,
    }, context(accountA, operatorActor));

    const lead = await executeQuery(db, 'lead.get', { lead_id: survivor.leadId }, context(accountA)) as {
      questions: Array<{ question_id: string; answer: string | null }>;
    };
    expect(lead.questions).toEqual([
      expect.objectContaining({ question_id: questionId, answer: 'Sí, dos cajones por departamento.' }),
    ]);
  });
});

describe('assistant context answers', () => {
  it('carries the five newest answers as text only, with the home name or null', async () => {
    const db = await freshDb();
    const { leadId, questionId: first } = await setup(db);
    const homeId = await seedProperty(db, 'Casa Roble');
    const { message_id: messageId } = await receive(db, leadId, 'Tell me more about the building.');
    const missing = [
      'Cuota de mantenimiento mensual',
      'Antigüedad de la fachada',
      'Permiso de construcción vigente',
      'Vista al mar disponible',
      'Número de cajones',
      'Gastos de escrituración',
    ];
    const ids = [first];
    for (const [index, text] of missing.entries()) {
      const { question_id: id } = await ask(db, leadId, messageId, text, index === 1 ? homeId : null);
      ids.push(id);
    }
    // Answer in order 1..7: the last answered is the newest.
    for (const [index, id] of ids.entries()) {
      await answer(db, id, `Respuesta número ${index + 1}, monto de 1,200 pesos.`);
    }

    const loaded = await loadAssistantContext(db, accountA, leadId);
    expect(loaded?.answers).toEqual([
      { missing: 'Gastos de escrituración', answer: 'Respuesta número 7, monto de 1,200 pesos.', propertyName: null },
      { missing: 'Número de cajones', answer: 'Respuesta número 6, monto de 1,200 pesos.', propertyName: null },
      { missing: 'Vista al mar disponible', answer: 'Respuesta número 5, monto de 1,200 pesos.', propertyName: null },
      { missing: 'Permiso de construcción vigente', answer: 'Respuesta número 4, monto de 1,200 pesos.', propertyName: null },
      { missing: 'Antigüedad de la fachada', answer: 'Respuesta número 3, monto de 1,200 pesos.', propertyName: 'Casa Roble' },
    ]);
  });
});
