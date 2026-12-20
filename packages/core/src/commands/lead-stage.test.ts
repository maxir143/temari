import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  accountA,
  apiKeyActor,
  assistantActor,
  context,
  freshDb,
  integrationActor,
  seedLead,
  systemActor,
  userActor,
} from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { leads, outbox } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { moveLeadStage, type Stage } from '../leads/stage.ts';
import { executeCommand, type Handler } from '../pipeline.ts';

type StagePair = readonly [from: Stage, to: Stage];

// Rules from docs/domains/leads.md, not from the transition table.
const LEGAL: StagePair[] = [
  ['new', 'contacted'],
  ['new', 'appointment'],
  ['contacted', 'appointment'],
  ['new', 'trash'],
  ['contacted', 'trash'],
  ['appointment', 'trash'],
  ['new', 'discarded'],
  ['contacted', 'discarded'],
  ['appointment', 'discarded'],
  ['trash', 'new'],
  ['discarded', 'new'],
];
const ILLEGAL: StagePair[] = [
  ['contacted', 'new'],
  ['appointment', 'new'],
  ['appointment', 'contacted'],
  ['trash', 'contacted'],
  ['trash', 'appointment'],
  ['trash', 'discarded'],
  ['discarded', 'contacted'],
  ['discarded', 'appointment'],
  ['discarded', 'trash'],
];
const SAME: Stage[] = ['new', 'contacted', 'appointment', 'trash', 'discarded'];

async function stageOf(db: Db, leadId: string): Promise<string | undefined> {
  const [lead] = await db.select({ stage: leads.stage }).from(leads).where(eq(leads.id, leadId));
  return lead?.stage;
}

async function stageChanges(db: Db): Promise<unknown[]> {
  const rows = await db.select({ envelope: outbox.envelope })
    .from(outbox)
    .where(eq(outbox.type, 'temari.lead.stage_changed.v1'));
  return rows.map((row) => (row.envelope as { data: unknown }).data);
}

async function setStage(db: Db, leadId: string, stage: Stage): Promise<void> {
  await db.update(leads).set({ stage }).where(eq(leads.id, leadId));
}

/** Reach the guarded transition through executeCommand, so the event must be stored too. */
async function applyStage(db: Db, leadId: string, to: Stage, reason?: string) {
  const handler: Handler = async (tx, _input, ctx) => {
    const [lead] = await tx.select({ stage: leads.stage }).from(leads)
      .where(and(eq(leads.id, leadId), eq(leads.accountId, ctx.accountId!)))
      .limit(1);
    const events = await moveLeadStage(tx, {
      accountId: ctx.accountId!,
      leadId,
      from: lead!.stage as Stage,
      to,
      ...(reason ? { reason } : {}),
    });
    return { output: { lead_id: leadId }, events };
  };
  return executeCommand(
    db,
    'lead.trash',
    { lead_id: leadId, reason: reason ?? 'motivo' },
    context(accountA),
    { 'lead.trash': handler },
  );
}

describe('lead stage', () => {
  let db: Db;
  let leadId: string;

  beforeEach(async () => {
    db = await freshDb();
    ({ leadId } = await seedLead(db));
  });

  it('refuses trash without a valid reason', async () => {
    for (const reason of [undefined, '', '   ', 'x'.repeat(501)]) {
      await expect(executeCommand(db, 'lead.trash', { lead_id: leadId, reason }, context(accountA)))
        .rejects.toMatchObject({ code: 'invalid_input' });
    }
    expect(await stageOf(db, leadId)).toBe('new');
    expect(await stageChanges(db)).toEqual([]);
  });

  it('refuses trash and reopen for every non-human actor', async () => {
    for (const actor of [assistantActor, integrationActor, systemActor]) {
      await expect(executeCommand(
        db, 'lead.trash', { lead_id: leadId, reason: 'sin interés' },
        context(accountA, actor),
      )).rejects.toMatchObject({ code: 'forbidden' });
      await expect(executeCommand(
        db, 'lead.reopen', { lead_id: leadId }, context(accountA, actor),
      )).rejects.toMatchObject({ code: 'forbidden' });
    }
    expect(await stageOf(db, leadId)).toBe('new');
    expect(await stageChanges(db)).toEqual([]);
  });

  it('trashes and reopens with user and api_key actors, emitting from and to', async () => {
    await expect(executeCommand(
      db, 'lead.trash', { lead_id: leadId, reason: 'sin interés' }, context(accountA, userActor),
    )).resolves.toEqual({ lead_id: leadId });
    expect(await stageOf(db, leadId)).toBe('trash');

    await expect(executeCommand(
      db, 'lead.reopen', { lead_id: leadId }, context(accountA, apiKeyActor),
    )).resolves.toEqual({ lead_id: leadId });
    expect(await stageOf(db, leadId)).toBe('new');
    expect(await stageChanges(db)).toEqual([
      {
        lead_id: leadId, ref_source: null, ref_id: null,
        from: 'new', to: 'trash', reason: 'sin interés',
      },
      {
        lead_id: leadId, ref_source: null, ref_id: null,
        from: 'trash', to: 'new',
      },
    ]);
  });

  it('refuses reopen on a lead that is not trashed', async () => {
    await expect(executeCommand(
      db, 'lead.reopen', { lead_id: leadId }, context(accountA, userActor),
    )).rejects.toMatchObject({ code: 'invalid_input', message: 'lead not trashed or discarded' });

    await executeCommand(
      db, 'lead.trash', { lead_id: leadId, reason: 'duplicado' }, context(accountA, userActor),
    );
    await expect(executeCommand(
      db, 'lead.reopen', { lead_id: leadId }, context(accountA, userActor),
    )).resolves.toEqual({ lead_id: leadId });
    await expect(executeCommand(
      db, 'lead.reopen', { lead_id: leadId }, context(accountA, userActor),
    )).rejects.toMatchObject({ code: 'invalid_input', message: 'lead not trashed or discarded' });
    expect(await stageChanges(db)).toHaveLength(2);
  });

  it('carries the lead ref on stage_changed and null refs for a lead ingested without one', async () => {
    const withRef = await executeCommand(db, 'lead.ingest', {
      contacts: [{ kind: 'phone', value: '+525512340001' }],
      source: 'api',
      ref_source: 'host-app',
      ref_id: 'ref-stage',
    }, context(accountA)) as { lead_id: string };
    await executeCommand(
      db, 'lead.trash', { lead_id: withRef.lead_id, reason: 'duplicado' },
      context(accountA, userActor),
    );

    const withoutRef = await executeCommand(db, 'lead.ingest', {
      contacts: [{ kind: 'phone', value: '+525512340002' }],
      source: 'api',
    }, context(accountA)) as { lead_id: string };
    await executeCommand(
      db, 'lead.trash', { lead_id: withoutRef.lead_id, reason: 'duplicado' },
      context(accountA, userActor),
    );

    const changes = await stageChanges(db) as Array<Record<string, unknown>>;
    expect(changes.find((data) => data.lead_id === withRef.lead_id)).toMatchObject({
      ref_source: 'host-app',
      ref_id: 'ref-stage',
    });
    expect(changes.find((data) => data.lead_id === withoutRef.lead_id)).toMatchObject({
      ref_source: null,
      ref_id: null,
    });
  });

  it('leaves assistant state alone when a lead is trashed', async () => {
    const paused = await seedLead(db, {
      assistantState: 'paused',
      leadPhone: '+525512345699',
      leadEmail: 'paused-stage@example.com',
    });
    await executeCommand(
      db, 'lead.trash', { lead_id: paused.leadId, reason: 'duplicado' }, context(accountA, userActor),
    );

    const [lead] = await db.select().from(leads).where(eq(leads.id, paused.leadId));
    expect(lead?.stage).toBe('trash');
    expect(lead?.assistantState).toBe('paused');
  });

  it.each(LEGAL)('allows %s -> %s and emits stage_changed', async (from, to) => {
    await setStage(db, leadId, from);
    await applyStage(db, leadId, to, (to === 'trash' || to === 'discarded') ? 'motivo' : undefined);

    expect(await stageOf(db, leadId)).toBe(to);
    const change = { lead_id: leadId, ref_source: null, ref_id: null, from, to };
    expect(await stageChanges(db)).toEqual([
      (to === 'trash' || to === 'discarded') ? { ...change, reason: 'motivo' } : change,
    ]);
  });

  it.each(ILLEGAL)('refuses %s -> %s', async (from, to) => {
    await setStage(db, leadId, from);

    await expect(applyStage(db, leadId, to, (to === 'trash' || to === 'discarded') ? 'motivo' : undefined))
      .rejects.toMatchObject({ code: 'invalid_input' });
    expect(await stageOf(db, leadId)).toBe(from);
    expect(await stageChanges(db)).toEqual([]);
  });

  it.each(SAME)('emits no stage_changed on a same-stage %s write', async (stage) => {
    await setStage(db, leadId, stage);
    await applyStage(db, leadId, stage);

    expect(await stageOf(db, leadId)).toBe(stage);
    expect(await stageChanges(db)).toEqual([]);
  });

  it('rolls back the stage write and its event when the command fails', async () => {
    const failing: Handler = async (tx, _input, ctx) => {
      await moveLeadStage(tx, {
        accountId: ctx.accountId!,
        leadId,
        from: 'new',
        to: 'trash',
        reason: 'motivo',
      });
      throw new CommandError('invalid_input', 'boom');
    };

    await expect(executeCommand(
      db, 'lead.trash', { lead_id: leadId, reason: 'motivo' }, context(accountA),
      { 'lead.trash': failing },
    )).rejects.toMatchObject({ code: 'invalid_input', message: 'boom' });
    expect(await stageOf(db, leadId)).toBe('new');
    expect(await stageChanges(db)).toEqual([]);
  });
});
