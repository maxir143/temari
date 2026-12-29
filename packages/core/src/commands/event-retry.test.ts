import { EventEnvelope } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  accountA,
  accountB,
  assistantActor,
  context,
  freshDb,
} from '../conversations/test-support.ts';
import { outbox } from '../db/schema.ts';
import { newId } from '../ids.ts';
import { claimBatch, markFailed } from '../outbox.ts';
import { executeCommand } from '../pipeline.ts';
import { executeQuery } from '../queries/pipeline.ts';

const LANE = 'webhook:sub-1';

const retryContext = (accountId: string) => ({ ...context(accountId), scopes: ['connections:write' as const] });

function webhookRow(id: string, accountId: string, status: string, attempts = 0) {
  const data = { subscription_id: 'sub-1', event: { type: 'temari.lead.ingested.v1', data: { lead_id: id } } };
  return {
    id,
    accountId,
    type: 'temari.webhook.delivery_requested.v1',
    subject: 'webhook_subscription/sub-1',
    lane: LANE,
    status,
    attempts,
    envelope: EventEnvelope.parse({
      specversion: '1.0',
      id,
      type: 'temari.webhook.delivery_requested.v1',
      source: `temari/accounts/${accountId}`,
      subject: 'webhook_subscription/sub-1',
      time: '2026-12-03T18:00:00Z',
      data,
      temariactor: { type: 'system', id: 'test_runner' },
      temaricorrelation: 'cmd_test_correlation',
    }),
  };
}

describe('event.retry and event.failed_list', () => {
  it('lists a delivery that failed 20 times, then retries it and claims it again with its data', async () => {
    const db = await freshDb();
    const id = newId();
    await db.insert(outbox).values(webhookRow(id, accountA, 'queued', 19));
    const [claimed] = await claimBatch(db, 10);
    await markFailed(db, id, `upstream 503 ${'x'.repeat(300)}`, claimed!.lockedAt!);

    const list = await executeQuery(db, 'event.failed_list', {}, context(accountA)) as {
      items: Array<Record<string, unknown>>; next_cursor: string | null;
    };
    expect(list.next_cursor).toBeNull();
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({
      event_id: id,
      type: 'temari.webhook.delivery_requested.v1',
      subject: 'webhook_subscription/sub-1',
      lane: LANE,
      attempts: 20,
    });
    expect(String(list.items[0]!.last_error)).toHaveLength(200);
    expect(list.items[0]).not.toHaveProperty('envelope');

    await expect(executeCommand(db, 'event.retry', { event_id: id }, retryContext(accountA)))
      .resolves.toEqual({ event_id: id, retried: true });
    const [row] = await db.select().from(outbox).where(eq(outbox.id, id));
    expect(row).toMatchObject({ status: 'queued', attempts: 0, lastError: null, lockedAt: null });

    const [reclaimed] = await claimBatch(db, 10);
    expect(reclaimed).toMatchObject({ id, attempts: 1 });
    expect(reclaimed!.envelope.data).toEqual(row!.envelope.data);
  });

  it('refuses another account and the assistant, and reports retried false for a row that is not failed', async () => {
    const db = await freshDb();
    const failedId = newId();
    const queuedId = newId();
    await db.insert(outbox).values([
      { ...webhookRow(failedId, accountA, 'failed', 20), lastError: 'upstream 500' },
      webhookRow(queuedId, accountA, 'queued'),
    ]);

    await expect(executeCommand(db, 'event.retry', { event_id: failedId }, retryContext(accountB)))
      .rejects.toMatchObject({ code: 'not_found' });
    await expect(executeCommand(db, 'event.retry', { event_id: failedId }, { ...retryContext(accountA), actor: assistantActor }))
      .rejects.toMatchObject({ code: 'forbidden' });
    await expect(executeCommand(db, 'event.retry', { event_id: queuedId }, retryContext(accountA)))
      .resolves.toEqual({ event_id: queuedId, retried: false });

    const other = await executeQuery(db, 'event.failed_list', {}, context(accountB)) as { items: unknown[] };
    expect(other.items).toEqual([]);
    const [still] = await db.select().from(outbox).where(and(eq(outbox.id, failedId), eq(outbox.status, 'failed')));
    expect(still).toBeDefined();
  });
});
