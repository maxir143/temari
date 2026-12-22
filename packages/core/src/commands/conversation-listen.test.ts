import { DEFAULT_ASSISTANT_KNOBS } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  accountA,
  apiKeyActor,
  assistantActor,
  context,
  freshDb,
  operatorActor,
  seedLead,
} from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { activities, assistantConfigs, conversations, leads, outbox } from '../db/schema.ts';
import { executeCommand, executeQuery, newId } from '../index.ts';

const settingsCtx = () => ({
  accountId: accountA,
  actor: apiKeyActor,
  correlationId: 'listen_test',
  scopes: ['connections:write' as const],
});

async function pin(db: Db, afterHandoff: 'listen' | 'off'): Promise<string> {
  const created = await executeCommand(db, 'assistant_config.create', {
    knobs: { ...DEFAULT_ASSISTANT_KNOBS, after_handoff: afterHandoff },
  }, settingsCtx()) as { config_id: string };
  return created.config_id;
}

async function sessionOf(db: Db, leadId: string) {
  const [row] = await db.select().from(conversations)
    .where(and(eq(conversations.accountId, accountA), eq(conversations.leadId, leadId)));
  return row;
}

describe('listening state', () => {
  it('copies the pinned after_handoff knob to the session on handoff', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await pin(db, 'off');

    await executeCommand(db, 'lead.handoff', {
      lead_id: leadId, reason: 'pide una persona',
    }, context(accountA, apiKeyActor));

    expect((await sessionOf(db, leadId))?.listening).toBe(false);
    expect(await executeQuery(db, 'lead.get', { lead_id: leadId }, context(accountA, apiKeyActor)))
      .toMatchObject({ listening: false });
  });

  it('defaults to listening when there is no pinned config', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    await executeCommand(db, 'lead.handoff', {
      lead_id: leadId, reason: 'pide una persona',
    }, context(accountA, apiKeyActor));

    expect((await sessionOf(db, leadId))?.listening).toBe(true);
    expect(await executeQuery(db, 'lead.get', { lead_id: leadId }, context(accountA, apiKeyActor)))
      .toMatchObject({ listening: true });
  });

  it('lets api_key and operator set the listening flag, and refuses the assistant or a non-handoff lead', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db, { assistantState: 'handoff' });
    const active = await seedLead(db, { leadPhone: '+525500000001', leadEmail: 'active@example.com' });

    const off = await executeCommand(db, 'conversation.listen_set', {
      lead_id: leadId, listening: false,
    }, context(accountA, apiKeyActor)) as { listening: boolean };
    expect(off).toEqual({ listening: false });
    expect((await sessionOf(db, leadId))?.listening).toBe(false);

    const on = await executeCommand(db, 'conversation.listen_set', {
      lead_id: leadId, listening: true,
    }, context(accountA, operatorActor)) as { listening: boolean };
    expect(on).toEqual({ listening: true });
    expect((await sessionOf(db, leadId))?.listening).toBe(true);

    await expect(executeCommand(db, 'conversation.listen_set', {
      lead_id: leadId, listening: false,
    }, context(accountA, assistantActor))).rejects.toMatchObject({ code: 'forbidden' });

    await expect(executeCommand(db, 'conversation.listen_set', {
      lead_id: active.leadId, listening: true,
    }, context(accountA, apiKeyActor))).rejects.toMatchObject({ code: 'invalid_input' });
  });

  it('reports listening only while the lead is in handoff', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db, { assistantState: 'paused' });

    await expect(executeCommand(db, 'conversation.listen_set', {
      lead_id: leadId, listening: true,
    }, context(accountA, apiKeyActor))).rejects.toMatchObject({ code: 'invalid_input' });

    const conversationId = newId();
    await db.insert(conversations).values({
      id: conversationId,
      accountId: accountA,
      leadId,
      channel: 'internal',
      listening: true,
    });
    expect(await executeQuery(db, 'lead.get', { lead_id: leadId }, context(accountA, apiKeyActor)))
      .toMatchObject({ listening: false });
  });
});

describe('handoff note and repeat', () => {
  it('stores a handoff note and returns it on lead.get', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    await executeCommand(db, 'lead.handoff', {
      lead_id: leadId,
      reason: 'pide una persona',
      note: '  Quiere hablar de financiamiento.  ',
    }, context(accountA, apiKeyActor));

    const result = await executeQuery(db, 'lead.get', { lead_id: leadId }, context(accountA, apiKeyActor)) as {
      handoff_note: { text: string; at: string } | null;
    };
    expect(result.handoff_note?.text).toBe('Quiere hablar de financiamiento.');
    expect(Date.parse(result.handoff_note!.at)).not.toBeNaN();
  });

  it('emits one repeat event with the note when the assistant hands off an already-handed-off lead', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db, { assistantState: 'handoff' });

    const result = await executeCommand(db, 'lead.handoff', {
      lead_id: leadId,
      reason: 'listening',
      note: 'No puede el jueves y no propone otra hora.',
    }, context(accountA, assistantActor));

    expect(result).toEqual({ lead_id: leadId });
    const rows = await db.select().from(outbox)
      .where(eq(outbox.type, 'temari.lead.handed_off.v1'));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.envelope.data).toMatchObject({
      lead_id: leadId,
      reason: 'listening',
      note: 'No puede el jueves y no propone otra hora.',
      repeat: true,
    });
    expect(await executeQuery(db, 'lead.get', { lead_id: leadId }, context(accountA, apiKeyActor)))
      .toMatchObject({
        handoff_note: { text: 'No puede el jueves y no propone otra hora.' },
      });
  });

  it('ignores a repeat without a note and an api_key repeat', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db, { assistantState: 'handoff' });

    await executeCommand(db, 'lead.handoff', {
      lead_id: leadId, reason: 'seguimiento',
    }, context(accountA, assistantActor));
    await executeCommand(db, 'lead.handoff', {
      lead_id: leadId, reason: 'seguimiento', note: 'Nota de api key',
    }, context(accountA, apiKeyActor));

    expect(await db.select().from(outbox)).toEqual([]);
    expect(await executeQuery(db, 'lead.get', { lead_id: leadId }, context(accountA, apiKeyActor)))
      .toMatchObject({ handoff_note: null });
  });

  it('clears the note on a first handoff without a note and hides it on resume', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await db.insert(conversations).values({
      id: newId(),
      accountId: accountA,
      leadId,
      channel: 'internal',
      handoffNote: 'Nota vieja',
      handoffNoteAt: new Date(),
    });

    await executeCommand(db, 'lead.handoff', {
      lead_id: leadId, reason: 'pide una persona',
    }, context(accountA, apiKeyActor));
    expect(await executeQuery(db, 'lead.get', { lead_id: leadId }, context(accountA, apiKeyActor)))
      .toMatchObject({ handoff_note: null });

    await executeCommand(db, 'lead.handoff', {
      lead_id: leadId, reason: 'listening', note: 'Nota nueva',
    }, context(accountA, assistantActor));
    await executeCommand(db, 'lead.assistant_resume', {
      lead_id: leadId,
    }, context(accountA, apiKeyActor));
    expect(await executeQuery(db, 'lead.get', { lead_id: leadId }, context(accountA, apiKeyActor)))
      .toMatchObject({ handoff_note: null });
  });

  it('hides the handoff note after a no_show resumes the assistant', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db, { assistantState: 'handoff' });
    await executeCommand(db, 'lead.handoff', {
      lead_id: leadId,
      reason: 'listening',
      note: 'Nota vieja',
    }, context(accountA, assistantActor));
    expect(await executeQuery(db, 'lead.get', { lead_id: leadId }, context(accountA, apiKeyActor)))
      .toMatchObject({ handoff_note: { text: 'Nota vieja' } });

    const activityId = newId();
    await db.insert(activities).values({
      id: activityId,
      accountId: accountA,
      leadId,
      kind: 'appointment',
      status: 'scheduled',
      startsAt: new Date(Date.now() - 3600_000),
      endsAt: new Date(Date.now() - 1800_000),
      createdBy: { type: 'system', id: 'test' },
    });
    await executeCommand(db, 'appointment.outcome', {
      activity_id: activityId,
      outcome: 'no_show',
    }, context(accountA, apiKeyActor));

    expect((await db.select().from(leads).where(eq(leads.id, leadId)))[0]?.assistantState)
      .toBe('active');
    expect(await executeQuery(db, 'lead.get', { lead_id: leadId }, context(accountA, apiKeyActor)))
      .toMatchObject({ handoff_note: null });
  });

  it('copies the knob again on a new handoff after resume', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const configId = await pin(db, 'off');
    await executeCommand(db, 'lead.handoff', {
      lead_id: leadId, reason: 'pide una persona',
    }, context(accountA, apiKeyActor));
    expect((await sessionOf(db, leadId))?.listening).toBe(false);

    await executeCommand(db, 'lead.assistant_resume', {
      lead_id: leadId,
    }, context(accountA, apiKeyActor));
    await executeCommand(db, 'assistant_config.overwrite', {
      config_id: configId,
      knobs: { after_handoff: 'listen' },
    }, settingsCtx());
    await executeCommand(db, 'lead.handoff', {
      lead_id: leadId, reason: 'pide una persona',
    }, context(accountA, apiKeyActor));
    expect((await sessionOf(db, leadId))?.listening).toBe(true);
    expect((await db.select().from(assistantConfigs).where(eq(assistantConfigs.id, configId)))[0]
      ?.afterHandoff).toBe('listen');
    expect((await db.select().from(leads).where(eq(leads.id, leadId)))[0]?.assistantState)
      .toBe('handoff');
  });
});
