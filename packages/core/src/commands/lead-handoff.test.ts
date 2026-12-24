import { DEFAULT_ASSISTANT_KNOBS, type AssistantKnobs } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  accountA,
  apiKeyActor,
  assistantActor,
  context,
  freshDb,
  seedLead,
  userActor,
} from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { conversations, leads, messages, outbox } from '../db/schema.ts';
import { executeCommand } from '../index.ts';
import type { CommandContext } from '../pipeline.ts';

function settingsCtx(): CommandContext {
  return {
    accountId: accountA,
    actor: apiKeyActor,
    correlationId: 'lead_handoff_test',
    scopes: ['connections:write'],
  };
}

let leadCounter = 0;

async function seedPinned(
  db: Db,
  knobs: Pick<AssistantKnobs, 'handoff_message_mode' | 'handoff_message'>,
  options: { replyUntil?: string } = {},
): Promise<string> {
  await executeCommand(db, 'assistant_config.create', {
    knobs: { ...DEFAULT_ASSISTANT_KNOBS, ...knobs },
  }, settingsCtx());
  leadCounter += 1;
  const { leadId } = await seedLead(db, {
    leadPhone: `+52551234${String(leadCounter).padStart(4, '0')}`,
    leadEmail: `handoff-${leadCounter}@example.com`,
  });
  await executeCommand(db, 'message.receive', {
    lead_id: leadId,
    body: 'Hola',
    ...(options.replyUntil ? { reply_until: options.replyUntil } : {}),
  }, context(accountA, userActor));
  return leadId;
}

async function outboundBodies(db: Db, leadId: string): Promise<string[]> {
  const rows = await db.select({ body: messages.body }).from(messages)
    .innerJoin(conversations, eq(messages.conversationId, conversations.id))
    .where(and(
      eq(conversations.leadId, leadId),
      eq(messages.direction, 'outbound'),
    ));
  return rows.map((row) => row.body);
}

describe('lead.handoff', () => {
  it('sends the fixed handoff text for an assistant handoff under always and budget', async () => {
    const db = await freshDb();
    const always = await seedPinned(db, {
      handoff_message_mode: 'always',
      handoff_message: 'Una persona te contactará por aquí.',
    });
    await executeCommand(db, 'lead.handoff', {
      lead_id: always, reason: 'cliente pide agente',
    }, context(accountA, assistantActor));
    expect(await outboundBodies(db, always)).toContain('Una persona te contactará por aquí.');
    const [handoffMessage] = await db.select({ category: messages.category }).from(messages)
      .innerJoin(conversations, eq(messages.conversationId, conversations.id))
      .where(and(
        eq(conversations.leadId, always),
        eq(messages.direction, 'outbound'),
      ));
    expect(handoffMessage?.category).toBe('handoff');
    const handoffEvent = (await db.select().from(outbox))
      .filter((row) => row.type === 'temari.message.delivery_requested.v1')
      .find((row) => (row.envelope.data as { lead_id: string }).lead_id === always);
    expect(handoffEvent?.envelope.data).toMatchObject({
      category: 'handoff',
      activity_id: null,
    });

    const budget = await seedPinned(db, {
      handoff_message_mode: 'budget',
      handoff_message: 'Seguimos por aquí con una persona.',
    });
    await executeCommand(db, 'lead.handoff', {
      lead_id: budget, reason: 'turn budget',
    }, context(accountA, assistantActor));
    expect(await outboundBodies(db, budget)).toContain('Seguimos por aquí con una persona.');
  });

  it('adds the fixed handoff line alone or after the reply only when handoff_message does not send', async () => {
    const db = await freshDb();
    const always = await seedPinned(db, {
      handoff_message_mode: 'always',
      handoff_message: 'Te atiende una persona.',
    });
    await executeCommand(db, 'lead.handoff', {
      lead_id: always, reason: 'cliente pide agente',
    }, {
      ...context(accountA, assistantActor),
      handoffReply: { body: 'Ya te atiendo.', category: 'reply' },
      handoffLine: { body: 'Un agente te escribirá por aquí.' },
    });
    const alwaysBodies = await outboundBodies(db, always);
    expect(alwaysBodies).toHaveLength(2);
    expect(alwaysBodies).toEqual(expect.arrayContaining(['Te atiende una persona.', 'Ya te atiendo.']));

    const off = await seedPinned(db, {
      handoff_message_mode: 'off',
      handoff_message: null,
    });
    await executeCommand(db, 'lead.handoff', {
      lead_id: off, reason: 'assistant produced no text',
    }, {
      ...context(accountA, assistantActor),
      handoffLine: { body: 'An agent will write to you here.' },
    });
    expect(await outboundBodies(db, off)).toEqual(['An agent will write to you here.']);

    const replied = await seedPinned(db, {
      handoff_message_mode: 'off',
      handoff_message: null,
    });
    await executeCommand(db, 'lead.handoff', {
      lead_id: replied, reason: 'cliente pide agente',
    }, {
      ...context(accountA, assistantActor),
      handoffReply: { body: 'Enseguida te atiende alguien.', category: 'reply' },
      handoffLine: { body: 'Un agente te escribirá por aquí.' },
    });
    expect(await outboundBodies(db, replied)).toEqual([
      'Enseguida te atiende alguien.\n\nUn agente te escribirá por aquí.',
    ]);
  });

  it('sends nothing when the mode does not match the reason or the actor is api_key or user', async () => {
    const db = await freshDb();
    const otherReason = await seedPinned(db, {
      handoff_message_mode: 'budget',
      handoff_message: 'Texto de presupuesto.',
    });
    await executeCommand(db, 'lead.handoff', {
      lead_id: otherReason, reason: 'cliente pide agente',
    }, context(accountA, assistantActor));
    expect(await outboundBodies(db, otherReason)).toEqual([]);

    const byApiKey = await seedPinned(db, {
      handoff_message_mode: 'always',
      handoff_message: 'Texto siempre.',
    });
    await executeCommand(db, 'lead.handoff', {
      lead_id: byApiKey, reason: 'cliente pide agente',
    }, context(accountA, apiKeyActor));
    expect(await outboundBodies(db, byApiKey)).toEqual([]);

    const byUser = await seedPinned(db, {
      handoff_message_mode: 'always',
      handoff_message: 'Texto para usuario.',
    });
    await executeCommand(db, 'lead.handoff', {
      lead_id: byUser, reason: 'cliente pide agente',
    }, context(accountA, userActor));
    expect(await outboundBodies(db, byUser)).toEqual([]);
  });

  it('sends nothing when the mode is off', async () => {
    const db = await freshDb();
    const off = await seedPinned(db, {
      handoff_message_mode: 'off',
      handoff_message: 'No debe enviarse.',
    });
    await executeCommand(db, 'lead.handoff', {
      lead_id: off, reason: 'cliente pide agente',
    }, context(accountA, assistantActor));
    expect(await outboundBodies(db, off)).toEqual([]);
  });

  it('hands off without sending text but emits the withheld event when the send window is closed', async () => {
    const db = await freshDb();
    const replyUntil = new Date(Date.now() - 60_000).toISOString();
    const closed = await seedPinned(db, {
      handoff_message_mode: 'always',
      handoff_message: 'Texto bloqueado por ventana.',
    }, { replyUntil });

    const result = await executeCommand(db, 'lead.handoff', {
      lead_id: closed, reason: 'cliente pide agente',
    }, context(accountA, assistantActor)) as { lead_id: string };

    expect(result).toEqual({ lead_id: closed });
    expect(await outboundBodies(db, closed)).toEqual([]);
    const withheld = await db.select().from(outbox)
      .where(eq(outbox.type, 'temari.message.withheld.v1'));
    expect(withheld).toHaveLength(1);
    expect(withheld[0]).toMatchObject({ subject: `lead/${closed}` });
    expect(withheld[0]?.envelope.data).toEqual({
      lead_id: closed,
      ref_source: null,
      ref_id: null,
      reason: 'window_closed',
      reply_until: replyUntil,
      body: 'Texto bloqueado por ventana.',
      attachments: [],
      channel: 'chat',
      service: null,
      category: 'handoff',
      activity_id: null,
    });
    expect((await db.select().from(outbox)
      .where(eq(outbox.type, 'temari.lead.handed_off.v1')))[0]).toMatchObject({
      subject: `lead/${closed}`,
    });
    const [lead] = await db.select().from(leads).where(eq(leads.id, closed));
    expect(lead?.assistantState).toBe('handoff');
  });
});
