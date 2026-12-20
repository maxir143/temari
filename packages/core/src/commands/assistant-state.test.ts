import type { Actor } from '@temari/contracts';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  accountA,
  accountB,
  apiKeyActor,
  assistantActor,
  context,
  freshDb,
  seedLead,
  userActor,
} from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { leads, outbox } from '../db/schema.ts';
import { withAccount } from '../db/scope.ts';
import { executeCommand, type EmittedEvent, type Handler } from '../pipeline.ts';
import { leadAssistantResumeHandler } from './lead-assistant-resume.ts';
import { leadHandoffHandler } from './lead-handoff.ts';
import { leadOptOutHandler } from './lead-opt-out.ts';
import { leadQualifyHandler } from './lead-qualify.ts';

type Result<T> = { output: T; events: EmittedEvent[] };

function run<T>(
  db: Db,
  accountId: string,
  handler: Handler,
  input: unknown,
  actor: Actor = apiKeyActor,
): Promise<Result<T>> {
  return withAccount(db, accountId, (tx) =>
    handler(tx, input, context(accountId, actor))) as Promise<Result<T>>;
}

describe('assistant state commands', () => {
  it('merges qualification fields', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await db.update(leads).set({
      qualification: { budget_min: 1_000_000, zone: 'Polanco', property_type: 'departamento' },
    }).where(eq(leads.id, leadId));

    const result = await run<{ lead_id: string }>(
      db, accountA, leadQualifyHandler,
      { lead_id: leadId, budget_max: 3_000_000, currency: 'MXN' },
    );

    expect(result.output).toEqual({ lead_id: leadId });
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({
      type: 'temari.lead.qualified.v1',
      accountId: accountA,
      subject: `lead/${leadId}`,
      data: { lead_id: leadId, fields: ['budget_max', 'currency'] },
    });
    const [lead] = await db.select().from(leads);
    expect(lead?.qualification).toEqual({
      budget_min: 1_000_000,
      budget_max: 3_000_000,
      currency: 'MXN',
      zone: 'Polanco',
      property_type: 'departamento',
    });
  });

  it('carries the lead ref on qualified and null refs for a lead ingested without one', async () => {
    const db = await freshDb();
    const withRef = await executeCommand(db, 'lead.ingest', {
      contacts: [{ kind: 'phone', value: '+525512340011' }],
      source: 'api',
      ref_source: 'host-app',
      ref_id: 'ref-qualify',
    }, context(accountA)) as { lead_id: string };
    await executeCommand(
      db, 'lead.qualify', { lead_id: withRef.lead_id, currency: 'MXN' }, context(accountA),
    );

    const withoutRef = await executeCommand(db, 'lead.ingest', {
      contacts: [{ kind: 'phone', value: '+525512340012' }],
      source: 'api',
    }, context(accountA)) as { lead_id: string };
    await executeCommand(
      db, 'lead.qualify', { lead_id: withoutRef.lead_id, currency: 'MXN' }, context(accountA),
    );

    const rows = await db.select({ envelope: outbox.envelope })
      .from(outbox)
      .where(eq(outbox.type, 'temari.lead.qualified.v1'));
    const events = rows.map((row) => (row.envelope as { data: Record<string, unknown> }).data);
    expect(events.find((data) => data.lead_id === withRef.lead_id)).toMatchObject({
      ref_source: 'host-app',
      ref_id: 'ref-qualify',
    });
    expect(events.find((data) => data.lead_id === withoutRef.lead_id)).toMatchObject({
      ref_source: null,
      ref_id: null,
    });
  });

  it('stores the catalog-keyed qualification fields next to the raw words', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    const result = await run<{ lead_id: string }>(
      db, accountA, leadQualifyHandler,
      {
        lead_id: leadId,
        operation: 'sale',
        kind: 'unit',
        subtype: 'apartment',
        use: 'residential',
        bedrooms_min: 2,
        bathrooms_min: 1,
      },
    );

    expect(result.output).toEqual({ lead_id: leadId });
    const [lead] = await db.select().from(leads);
    expect(lead?.qualification).toEqual({
      operation: 'sale',
      kind: 'unit',
      subtype: 'apartment',
      use: 'residential',
      bedrooms_min: 2,
      bathrooms_min: 1,
    });
  });

  it('refuses budget_min above the merged budget_max', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await db.update(leads).set({
      qualification: { budget_max: 2_000_000 },
    }).where(eq(leads.id, leadId));

    await expect(run(db, accountA, leadQualifyHandler, {
      lead_id: leadId,
      budget_min: 3_000_000,
    })).rejects.toMatchObject({ code: 'invalid_input' });

    const [lead] = await db.select().from(leads);
    // oxlint-disable-next-line no-unsafe-optional-chaining — undefined lead fails the test loudly anyway
    expect(lead?.qualification)
      .toEqual({ budget_max: 2_000_000 });
  });

  it('hands off from active and is idempotent when already handed off', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const input = { lead_id: leadId, reason: 'cliente pide agente' };

    const result = await run<{ lead_id: string }>(
      db, accountA, leadHandoffHandler, input, assistantActor,
    );

    expect(result.output).toEqual({ lead_id: leadId });
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({
      type: 'temari.lead.handed_off.v1',
      accountId: accountA,
      subject: `lead/${leadId}`,
      data: input,
    });
    const [lead] = await db.select().from(leads);
    expect(lead?.assistantState).toBe('handoff');

    const again = await run<{ lead_id: string }>(
      db, accountA, leadHandoffHandler, input, userActor,
    );
    expect(again.events).toEqual([]);
    const [after] = await db.select().from(leads);
    expect(after?.assistantState).toBe('handoff');
  });

  it('refuses handoff on an opted-out lead', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db, { assistantState: 'opted_out' });

    await expect(run(db, accountA, leadHandoffHandler, {
      lead_id: leadId,
      reason: 'seguimiento',
    }, userActor)).rejects.toMatchObject({ code: 'invalid_input' });

    const [lead] = await db.select().from(leads);
    expect(lead?.assistantState).toBe('opted_out');
  });

  it('sees an opt-out that commits while handoff waits on the lead lock', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    let signalLocked!: () => void;
    const locked = new Promise<void>((resolve) => { signalLocked = resolve; });
    let allowCommit!: () => void;
    const canCommit = new Promise<void>((resolve) => { allowCommit = resolve; });

    const optOut = withAccount(db, accountA, async (tx) => {
      await leadOptOutHandler(tx, { lead_id: leadId }, context(accountA, userActor));
      signalLocked();
      await canCommit;
    });

    await locked;
    const handoff = run<{ lead_id: string }>(
      db, accountA, leadHandoffHandler,
      { lead_id: leadId, reason: 'seguimiento' }, userActor,
    );
    // Let handoff reach the lead row lock before opt_out commits.
    await new Promise((resolve) => setTimeout(resolve, 25));
    allowCommit();
    await optOut;

    await expect(handoff).rejects.toMatchObject({ code: 'invalid_input' });
    const [lead] = await db.select().from(leads);
    expect(lead?.assistantState).toBe('opted_out');
  });

  it('forbids the assistant from resuming', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db, { assistantState: 'handoff' });

    await expect(run(db, accountA, leadAssistantResumeHandler,
      { lead_id: leadId }, assistantActor)).rejects.toMatchObject({ code: 'forbidden' });

    const [lead] = await db.select().from(leads);
    expect(lead?.assistantState).toBe('handoff');
  });

  it('lets a human resume and emits one event', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db, { assistantState: 'paused' });

    const result = await run<{ lead_id: string }>(
      db, accountA, leadAssistantResumeHandler, { lead_id: leadId }, userActor,
    );

    expect(result.output).toEqual({ lead_id: leadId });
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({
      type: 'temari.lead.assistant_resumed.v1',
      accountId: accountA,
      subject: `lead/${leadId}`,
      data: { lead_id: leadId },
    });
    const [lead] = await db.select().from(leads);
    expect(lead?.assistantState).toBe('active');
  });

  it('does not let another account touch the lead', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    await expect(run(db, accountB, leadQualifyHandler,
      { lead_id: leadId, zone: 'Polanco' }, userActor)).rejects.toMatchObject({
      code: 'invalid_input',
    });
    await expect(run(db, accountB, leadHandoffHandler,
      { lead_id: leadId, reason: 'test' }, userActor)).rejects.toMatchObject({
      code: 'invalid_input',
    });
    await expect(run(db, accountB, leadAssistantResumeHandler,
      { lead_id: leadId }, userActor)).rejects.toMatchObject({ code: 'invalid_input' });
    const [lead] = await db.select().from(leads);
    expect(lead).toMatchObject({ assistantState: 'active', qualification: {} });
  });

  it('keeps both fields when two qualifies interleave (lost update)', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    const qualify = (input: Record<string, unknown>) => executeCommand(
      db, 'lead.qualify', { lead_id: leadId, ...input }, context(accountA),
    );
    await Promise.all([
      qualify({ zone: 'Polanco' }),
      qualify({ timing: 'este a\u00f1o' }),
    ]);

    const [lead] = await db.select().from(leads);
    // oxlint-disable-next-line no-unsafe-optional-chaining — undefined lead fails the test loudly anyway
    expect(lead?.qualification)
      .toEqual({ zone: 'Polanco', timing: 'este a\u00f1o' });
  });

  it('forbids an assistant from resuming under another account', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db, { assistantState: 'handoff' });

    await expect(run(db, accountB, leadAssistantResumeHandler,
      { lead_id: leadId }, assistantActor)).rejects.toMatchObject({ code: 'forbidden' });

    const [lead] = await db.select().from(leads);
    expect(lead?.assistantState).toBe('handoff');
  });
});
