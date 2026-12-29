import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  accountA,
  apiKeyActor,
  assistantActor,
  context,
  freshDb,
  seedLead,
  systemActor,
  userActor,
} from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { outbox, leads } from '../db/schema.ts';
import { executeCommand } from '../index.ts';
import type { CommandContext } from '../pipeline.ts';

const HANDED_OFF_AT = new Date(Date.now() - 2 * 3_600_000).toISOString();

function checkCtx(key = 'check'): CommandContext {
  return {
    accountId: accountA,
    actor: systemActor,
    correlationId: 'handoff_check_test',
    idempotencyKey: key,
  };
}

/** A lead handed off to a person by the assistant, through the public commands. */
async function handedOffLead(db: Db): Promise<string> {
  const { leadId } = await seedLead(db, {
    leadPhone: '+525512340001',
    leadEmail: 'handoff-check@example.com',
  });
  await executeCommand(db, 'message.receive', {
    lead_id: leadId,
    body: 'Hola, quiero una cita',
  }, context(accountA, userActor));
  await executeCommand(db, 'lead.handoff', {
    lead_id: leadId,
    reason: 'cliente pide agente',
  }, context(accountA, assistantActor));
  return leadId;
}

async function check(db: Db, leadId: string, key?: string) {
  return executeCommand(db, 'lead.handoff_check', {
    lead_id: leadId,
    handed_off_at: HANDED_OFF_AT,
    reason: 'cliente pide agente',
  }, checkCtx(key));
}

async function unansweredRows(db: Db): Promise<number> {
  return (await db.select().from(outbox))
    .filter((row) => row.type === 'temari.lead.handoff_unanswered.v1').length;
}

describe('lead.handoff_check', () => {
  it('reports a handoff that nobody answered, with no message to the lead', async () => {
    const db = await freshDb();
    const leadId = await handedOffLead(db);
    const result = await check(db, leadId);
    expect(result).toEqual({ emitted: true });
    const [row] = (await db.select().from(outbox))
      .filter((event) => event.type === 'temari.lead.handoff_unanswered.v1');
    expect(row?.envelope.data).toMatchObject({
      lead_id: leadId,
      reason: 'cliente pide agente',
      handed_off_at: HANDED_OFF_AT,
    });
    const [lead] = await db.select().from(leads).where(eq(leads.id, leadId));
    expect(lead?.assistantState).toBe('handoff');
  });

  it('is silent after a human reply', async () => {
    const db = await freshDb();
    const leadId = await handedOffLead(db);
    await executeCommand(db, 'message.reply', {
      lead_id: leadId,
      body: 'Hola, soy Ana, te escribo ahora',
    }, context(accountA, apiKeyActor));
    expect((await check(db, leadId))).toEqual({ emitted: false });
    expect(await unansweredRows(db)).toBe(0);
  });

  it('is silent after a call is logged for the lead', async () => {
    const db = await freshDb();
    const leadId = await handedOffLead(db);
    await executeCommand(db, 'call.log', {
      lead_id: leadId,
      started_at: new Date().toISOString(),
      direction: 'outbound',
      duration_seconds: 120,
    }, context(accountA, apiKeyActor));
    expect((await check(db, leadId))).toEqual({ emitted: false });
  });

  it('is silent after the assistant is resumed, opted out or the lead is purged', async () => {
    const resumed = await freshDb();
    const resumedLead = await handedOffLead(resumed);
    await executeCommand(resumed, 'lead.assistant_resume', { lead_id: resumedLead }, context(accountA, apiKeyActor));
    expect((await check(resumed, resumedLead))).toEqual({ emitted: false });

    const optedOut = await freshDb();
    const optedOutLead = await handedOffLead(optedOut);
    await executeCommand(optedOut, 'lead.opt_out', { lead_id: optedOutLead }, context(accountA, apiKeyActor));
    expect((await check(optedOut, optedOutLead))).toEqual({ emitted: false });

    const purged = await freshDb();
    const purgedLead = await handedOffLead(purged);
    await executeCommand(purged, 'lead.purge', { lead_id: purgedLead }, context(accountA, apiKeyActor));
    expect((await check(purged, purgedLead))).toEqual({ emitted: false });
  });

  it('emits once per handoff, also when the same check is retried', async () => {
    const db = await freshDb();
    const leadId = await handedOffLead(db);
    await check(db, leadId, 'retry-key');
    await check(db, leadId, 'retry-key');
    expect(await unansweredRows(db)).toBe(1);
  });
});
