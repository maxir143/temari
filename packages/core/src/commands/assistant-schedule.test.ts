import { describe, expect, it } from 'vitest';
import {
  accountA,
  apiKeyActor,
  context,
  freshDb,
  seedLead,
  systemActor,
  userActor,
} from '../conversations/test-support.ts';
import { outbox } from '../db/schema.ts';
import { newId } from '../ids.ts';
import { executeCommand, type CommandContext } from '../pipeline.ts';

const AT = '2030-01-01T15:00:00.000Z';

function systemContext(idempotencyKey?: string): CommandContext {
  return {
    ...context(accountA, systemActor),
    ...(idempotencyKey ? { idempotencyKey } : {}),
  };
}

describe('assistant.schedule', () => {
  it('emits a due event available at the requested future instant', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    const output = await executeCommand(db, 'assistant.schedule', {
      lead_id: leadId,
      purpose: 'first_contact',
      step: 0,
      at: AT,
    }, systemContext()) as { scheduled_at: string };

    expect(output).toEqual({ scheduled_at: AT });
    const [row] = await db.select().from(outbox);
    expect(row).toMatchObject({
      type: 'temari.assistant.due.v1',
      accountId: accountA,
      subject: `lead/${leadId}`,
    });
    expect(row?.availableAt.toISOString()).toBe(AT);
    expect(row?.envelope.data).toMatchObject({
      lead_id: leadId,
      purpose: 'first_contact',
      step: 0,
    });
  });

  it('passes after_message_id into the due event', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const afterMessageId = newId();

    await executeCommand(db, 'assistant.schedule', {
      lead_id: leadId,
      purpose: 'follow_up',
      step: 0,
      silence_from: '2030-01-01T12:00:00.000Z',
      after_message_id: afterMessageId,
      at: AT,
    }, systemContext());

    const [row] = await db.select().from(outbox);
    expect(row?.envelope.data).toMatchObject({
      lead_id: leadId,
      purpose: 'follow_up',
      step: 0,
      silence_from: '2030-01-01T12:00:00.000Z',
      after_message_id: afterMessageId,
    });
  });

  it('passes a visit reminder through with its activity id', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const activityId = newId();

    await executeCommand(db, 'assistant.schedule', {
      lead_id: leadId,
      purpose: 'visit_reminder',
      step: 1,
      activity_id: activityId,
      starts_at: '2030-01-02T15:00:00.000Z',
      at: AT,
    }, systemContext());

    const [row] = await db.select().from(outbox);
    expect(row?.envelope.data).toMatchObject({
      lead_id: leadId,
      purpose: 'visit_reminder',
      step: 1,
      activity_id: activityId,
      starts_at: '2030-01-02T15:00:00.000Z',
    });
  });

  it('refuses user and api_key actors', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    for (const actor of [userActor, apiKeyActor]) {
      await expect(executeCommand(db, 'assistant.schedule', {
        lead_id: leadId,
        purpose: 'first_contact',
        step: 0,
        at: AT,
      }, context(accountA, actor))).rejects.toMatchObject({ code: 'forbidden' });
    }
  });

  it('returns not_found for a lead outside the account', async () => {
    const db = await freshDb();
    await expect(executeCommand(db, 'assistant.schedule', {
      lead_id: newId(),
      purpose: 'first_contact',
      step: 0,
      at: AT,
    }, systemContext())).rejects.toMatchObject({ code: 'not_found' });
  });

  it('writes one outbox row when the same idempotency key repeats', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const input = {
      lead_id: leadId,
      purpose: 'first_contact',
      step: 0,
      at: AT,
    };

    await executeCommand(db, 'assistant.schedule', input, systemContext('schedule-once'));
    await executeCommand(db, 'assistant.schedule', input, systemContext('schedule-once'));

    expect(await db.select().from(outbox)).toHaveLength(1);
  });
});
