import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  accountA,
  context,
  freshDb,
  seedLead,
  userActor,
} from '../conversations/test-support.ts';
import { conversations, leads, messages } from '../db/schema.ts';
import { newId } from '../ids.ts';
import { executeCommand } from '../pipeline.ts';

async function seedInbound() {
  const db = await freshDb();
  const { leadId } = await seedLead(db);
  const received = await executeCommand(db, 'message.receive', {
    lead_id: leadId,
    body: 'Hola, ¿sigue disponible?',
    channel: 'chat',
  }, context(accountA, userActor)) as { message_id: string; conversation_id: string };
  const stored = await db.select().from(messages).where(eq(messages.id, received.message_id));
  return { db, leadId, inboundId: received.message_id, inboundCreatedAt: stored[0]!.createdAt };
}

describe('message.reply internal anchor check', () => {
  it('refuses a reply when a newer inbound changed the anchor, storing nothing', async () => {
    const { db, leadId } = await seedInbound();

    await expect(executeCommand(db, 'message.reply', {
      lead_id: leadId,
      body: 'Respuesta',
    }, {
      ...context(accountA, userActor),
      anchor: { inboundId: '018f0000-0000-7000-8000-0000000000ff' },
    })).rejects.toMatchObject({ code: 'conflict', message: 'reply_anchor_changed' });

    const outbound = (await db.select().from(messages))
      .filter((message) => message.direction === 'outbound');
    expect(outbound).toEqual([]);
  });

  it('stores the reply when the inbound anchor still matches', async () => {
    const { db, leadId, inboundId } = await seedInbound();

    const output = await executeCommand(db, 'message.reply', {
      lead_id: leadId,
      body: 'Respuesta',
    }, {
      ...context(accountA, userActor),
      anchor: { inboundId },
    }) as { message_id: string };

    expect(output.message_id).toEqual(expect.any(String));
    const outbound = (await db.select().from(messages))
      .filter((message) => message.direction === 'outbound');
    expect(outbound).toHaveLength(1);
  });

  it('refuses a stale follow-up anchor when a newer message exists', async () => {
    const { db, leadId, inboundId } = await seedInbound();

    await expect(executeCommand(db, 'message.reply', {
      lead_id: leadId,
      body: 'Seguimiento',
    }, {
      ...context(accountA, userActor),
      anchor: { newestMessageId: '018f0000-0000-7000-8000-0000000000ff' },
    })).rejects.toMatchObject({ code: 'conflict', message: 'message_anchor_changed' });

    const output = await executeCommand(db, 'message.reply', {
      lead_id: leadId,
      body: 'Seguimiento',
    }, {
      ...context(accountA, userActor),
      anchor: { newestMessageId: inboundId },
    }) as { message_id: string };
    expect(output.message_id).toEqual(expect.any(String));
  });

  it('refuses a reply whose inbound a human already answered', async () => {
    const { db, leadId, inboundId, inboundCreatedAt } = await seedInbound();
    await db.insert(messages).values({
      id: newId(),
      accountId: accountA,
      conversationId: (await db.select().from(conversations))[0]!.id,
      direction: 'outbound',
      channel: 'chat',
      body: 'Yo le contesto',
      status: 'sent',
      sentBy: userActor,
      createdAt: new Date(inboundCreatedAt.getTime() + 1000),
    });

    await expect(executeCommand(db, 'message.reply', {
      lead_id: leadId,
      body: 'Respuesta del asistente',
    }, {
      ...context(accountA, userActor),
      anchor: { unansweredInboundId: inboundId },
    })).rejects.toMatchObject({ code: 'conflict', message: 'reply_answered' });

    const outbound = (await db.select().from(messages))
      .filter((message) => message.direction === 'outbound');
    expect(outbound).toHaveLength(1);
  });

  it('refuses a reply anchored to another run lease', async () => {
    const { db, leadId } = await seedInbound();
    const runId = newId();
    await db.update(leads).set({ assistantRunId: runId }).where(eq(leads.id, leadId));

    await expect(executeCommand(db, 'message.reply', {
      lead_id: leadId,
      body: 'Respuesta',
    }, {
      ...context(accountA, userActor),
      anchor: { runId: newId() },
    })).rejects.toMatchObject({ code: 'conflict', message: 'lease_lost' });

    const output = await executeCommand(db, 'message.reply', {
      lead_id: leadId,
      body: 'Respuesta',
    }, {
      ...context(accountA, userActor),
      anchor: { runId },
    }) as { message_id: string };
    expect(output.message_id).toEqual(expect.any(String));
  });

  it('refuses a reply when the lead is no longer active unless the run handed off or booked', async () => {
    const { db, leadId } = await seedInbound();
    await db.update(leads).set({ assistantState: 'paused' }).where(eq(leads.id, leadId));

    await expect(executeCommand(db, 'message.reply', {
      lead_id: leadId,
      body: 'Respuesta',
    }, {
      ...context(accountA, userActor),
      anchor: { requireActive: true },
    })).rejects.toMatchObject({ code: 'conflict', message: 'lead_not_active' });

    await db.update(leads).set({ assistantState: 'handoff' }).where(eq(leads.id, leadId));
    await expect(executeCommand(db, 'message.reply', {
      lead_id: leadId,
      body: 'Respuesta',
    }, {
      ...context(accountA, userActor),
      anchor: { requireActive: true },
    })).rejects.toMatchObject({ code: 'conflict', message: 'lead_not_active' });

    const output = await executeCommand(db, 'message.reply', {
      lead_id: leadId,
      body: 'Un agente te escribirá por aquí.',
    }, {
      ...context(accountA, userActor),
      anchor: { requireActive: false },
    }) as { message_id: string };
    expect(output.message_id).toEqual(expect.any(String));
  });

  it('refuses a pending opt-out before the send gate error', async () => {
    const { db, leadId } = await seedInbound();
    await db.update(conversations).set({ optOutRequestedAt: new Date() });

    await expect(executeCommand(db, 'message.reply', {
      lead_id: leadId,
      body: 'Respuesta',
    }, {
      ...context(accountA, userActor),
      anchor: { requireActive: true },
    })).rejects.toMatchObject({ code: 'conflict', message: 'opt_out_pending' });
  });
});

describe('message.reply lead edit guard', () => {
  it('refuses a reply built before the lead edited its inbound', async () => {
    const { db, leadId, inboundId } = await seedInbound();
    await executeCommand(db, 'message.edit', {
      message_id: inboundId,
      body: 'Hola, ¿sigue disponible el martes?',
    }, context(accountA, userActor));

    await expect(executeCommand(db, 'message.reply', {
      lead_id: leadId,
      body: 'Respuesta',
    }, {
      ...context(accountA, userActor),
      anchor: { inboundId, leadEditedAt: null },
    })).rejects.toMatchObject({ code: 'conflict', message: 'reply_anchor_changed' });
  });
});
