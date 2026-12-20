import { modelCallRecord, type Actor } from '@temari/contracts';
import { eq, sql } from 'drizzle-orm';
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
import { leads, modelCalls, outbox } from '../db/schema.ts';
import { withAccount, withSystem } from '../db/scope.ts';
import { newId } from '../ids.ts';
import { executeCommand, type EmittedEvent, type Handler } from '../pipeline.ts';
import { leadAssistantResumeHandler } from './lead-assistant-resume.ts';
import { leadHandoffHandler } from './lead-handoff.ts';
import { leadOptOutHandler } from './lead-opt-out.ts';
import { leadQualifyHandler } from './lead-qualify.ts';
import { modelCallRecordHandler } from './model-call-record.ts';

type Result<T> = { output: T; events: EmittedEvent[] };
const modelCallInput = {
  purpose: 'reply',
  model: 'test-model',
  prompt_version: 'v1',
  input_tokens: 12,
  output_tokens: 34,
  cache_read_tokens: 5,
  cache_write_tokens: 2,
  reasoning_tokens: 7,
  latency_ms: 56,
  outcome: 'ok' as const,
};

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

  it('records a model call but forbids a user actor', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const input = { ...modelCallInput, lead_id: leadId };

    const result = await run<{ model_call_id: string }>(
      db, accountA, modelCallRecordHandler, input, assistantActor,
    );

    const [row] = await db.select().from(modelCalls);
    expect(row).toMatchObject({
      id: result.output.model_call_id,
      accountId: accountA,
      leadId,
      purpose: 'reply',
      model: 'test-model',
      promptVersion: 'v1',
      inputTokens: 12,
      outputTokens: 34,
      cacheReadTokens: 5,
      cacheWriteTokens: 2,
      reasoningTokens: 7,
      latencyMs: 56,
      outcome: 'ok',
      error: null,
    });
    expect(result.events).toEqual([]);
    await expect(run(db, accountA, modelCallRecordHandler, input, userActor))
      .rejects.toMatchObject({ code: 'forbidden' });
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
    await expect(run(db, accountB, modelCallRecordHandler,
      { ...modelCallInput, lead_id: leadId }, assistantActor))
      .rejects.toMatchObject({ code: 'invalid_input' });

    const [lead] = await db.select().from(leads);
    expect(lead).toMatchObject({ assistantState: 'active', qualification: {} });
    expect(await db.select().from(modelCalls)).toEqual([]);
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

  it('forbids an assistant from recording a call or resuming under another account', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db, { assistantState: 'handoff' });

    await expect(run(db, accountB, modelCallRecordHandler,
      { ...modelCallInput, lead_id: leadId }, assistantActor))
      .rejects.toMatchObject({ code: 'invalid_input' });
    await expect(run(db, accountB, leadAssistantResumeHandler,
      { lead_id: leadId }, assistantActor)).rejects.toMatchObject({ code: 'forbidden' });

    expect(await db.select().from(modelCalls)).toEqual([]);
    const [lead] = await db.select().from(leads);
    expect(lead?.assistantState).toBe('handoff');
  });

  it('fails closed on model_calls RLS without the right tenant', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await run(db, accountA, modelCallRecordHandler, {
      ...modelCallInput, lead_id: leadId,
    }, assistantActor);

    await withAccount(db, accountB, async (tx) => {
      expect(await tx.select().from(modelCalls)).toEqual([]);
    });
    await expect(withAccount(db, accountB, (tx) => tx.insert(modelCalls).values({
      id: newId(),
      accountId: accountA,
      leadId,
      purpose: 'reply',
      model: 'test-model',
      promptVersion: 'v1',
      inputTokens: 1,
      outputTokens: 1,
      latencyMs: 1,
      outcome: 'ok',
    }))).rejects.toThrow();
    await withSystem(db, async (tx) => {
      expect(await tx.select().from(modelCalls)).toEqual([]);
    });

    // The table must be forced, not merely enabled, or the owning role would bypass the policy.
    const [rls] = (await db.execute(sql`
      select relrowsecurity, relforcerowsecurity from pg_class
      where oid = 'public.model_calls'::regclass
    `)).rows as Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>;
    expect(rls).toEqual({ relrowsecurity: true, relforcerowsecurity: true });

    const policies = (await db.execute(sql`
      select policyname, roles::text as roles, qual, with_check from pg_policies
      where schemaname = 'public' and tablename = 'model_calls'
    `)).rows as Array<{ policyname: string; roles: string; qual: string; with_check: string }>;
    expect(policies).toHaveLength(1);
    expect(policies[0]?.policyname).toBe('tenant_isolation');
    expect(policies[0]?.roles).toBe('{temari_app}');
    const tenantPredicate =
      "(account_id = (NULLIF(current_setting('app.account_id'::text, true), ''::text))::uuid)";
    expect(policies[0]?.qual).toBe(tenantPredicate);
    expect(policies[0]?.with_check).toBe(tenantPredicate);
  });

  it('takes the model call account from scope and only allows ok/error outcomes', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const base = {
      purpose: 'reply',
      model: 'test-model',
      prompt_version: 'v1',
      input_tokens: 1,
      output_tokens: 1,
      latency_ms: 1,
    };

    expect(modelCallRecord.input.parse({ ...base, account_id: accountB, outcome: 'ok' }))
      .not.toHaveProperty('account_id');
    expect(modelCallRecord.input.safeParse({ ...base, outcome: 'refused' }).success).toBe(false);

    await run(db, accountA, modelCallRecordHandler, {
      ...base, account_id: accountB, lead_id: leadId, outcome: 'ok',
    }, assistantActor);
    const [row] = await db.select().from(modelCalls);
    expect(row?.accountId).toBe(accountA);

    await expect(withAccount(db, accountA, (tx) => tx.insert(modelCalls).values({
      id: newId(),
      accountId: accountA,
      leadId,
      purpose: base.purpose,
      model: base.model,
      promptVersion: base.prompt_version,
      inputTokens: base.input_tokens,
      outputTokens: base.output_tokens,
      latencyMs: base.latency_ms,
      outcome: 'refused',
    }))).rejects.toThrow();
  });

  it('never stores prompt or reply text on a model call', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const secret = 'CONFIDENTIAL-PROMPT-AND-REPLY-TEXT';

    await run(db, accountA, modelCallRecordHandler, {
      ...modelCallInput, lead_id: leadId,
      prompt: secret, reply: secret, response: secret, body: secret,
    }, assistantActor);

    const [row] = await db.select().from(modelCalls);
    expect(row).toBeDefined();
    expect(Object.keys(row!).sort()).toEqual([
      'accountId', 'createdAt', 'error', 'id', 'inputTokens', 'latencyMs', 'leadId',
      'model', 'outcome', 'promptVersion', 'provider', 'purpose', 'outputTokens', 'slot',
      'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens',
    ].sort());
    expect(JSON.stringify(row)).not.toContain(secret);
  });
});
