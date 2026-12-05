import {
  EventEnvelope,
  webhookDeliveryRequestedV1,
  type EventEnvelope as Envelope,
  type Scope,
} from '@temari/contracts';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import { executeCommand, type CommandContext } from '../index.ts';
import { schema } from '../testing.ts';;
import { encryptSecret } from '../secrets.ts';
import { createTestDb } from '../testing.ts';

const accountA = '018f0000-0000-7000-8000-00000000000a';
const accountB = '018f0000-0000-7000-8000-00000000000b';
const secretsKey = `${'a'.repeat(43)}=`;
const leadId = '018f0000-0000-7000-8000-0000000000c';

function context(idempotencyKey?: string, scopes: Scope[] = []): CommandContext {
  return {
    accountId: accountA,
    actor: { type: 'system', id: 'worker' },
    correlationId: 'cmd_test',
    ...(idempotencyKey ? { idempotencyKey } : {}),
    ...(scopes.length ? { scopes } : {}),
  };
}

function envelope(
  type: string,
  sourceAccount: string,
  data: unknown = { lead_id: leadId, source: 'api' },
): Envelope {
  return EventEnvelope.parse({
    specversion: '1.0',
    id: newId(),
    type,
    source: `temari/accounts/${sourceAccount}`,
    subject: `lead/${leadId}`,
    time: '2026-12-04T00:00:00.000Z',
    data,
    temariactor: { type: 'system', id: 'test_runner' },
    temaricorrelation: 'cmd_test',
  });
}

async function subscribe(
  db: Db,
  accountId: string,
  eventTypes: string[],
  options: { status?: string; deletedAt?: Date } = {},
): Promise<string> {
  const id = newId();
  await db.insert(schema.webhookSubscriptions).values({
    id,
    accountId,
    url: `https://hooks.example.com/${id}`,
    eventTypes,
    secretCiphertext: encryptSecret(`whsec_${'a'.repeat(43)}=`, secretsKey),
    status: options.status ?? 'active',
    deletedAt: options.deletedAt ?? null,
    createdBy: 'test',
  });
  return id;
}

async function deliveries(db: Db) {
  return db.select().from(schema.outbox)
    .where(eq(schema.outbox.type, webhookDeliveryRequestedV1.type));
}

describe('webhook.fanout', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
    await db.insert(schema.accounts).values([
      { id: accountA, name: 'A', country: 'MX', timezone: 'America/Mexico_City' },
      { id: accountB, name: 'B', country: 'MX', timezone: 'America/Mexico_City' },
    ]);
  }, 30_000);

  it('appends one delivery per matching subscription only', async () => {
    const first = await subscribe(db, accountA, ['temari.lead.ingested.v1']);
    const both = await subscribe(db, accountA, ['temari.lead.ingested.v1', 'temari.lead.qualified.v1']);
    await subscribe(db, accountA, ['temari.lead.qualified.v1']);
    await subscribe(db, accountA, ['temari.lead.ingested.v1'], { status: 'disabled' });
    await subscribe(db, accountA, ['temari.lead.ingested.v1'], { deletedAt: new Date() });
    await subscribe(db, accountB, ['temari.lead.ingested.v1']);

    const event = envelope('temari.lead.ingested.v1', accountA);
    const result = await executeCommand(db, 'webhook.fanout', { event }, context());

    expect(result).toEqual({ deliveries: 2 });
    const rows = await deliveries(db);
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.accountId)).toEqual([accountA, accountA]);
    const parsed = rows.map((row) => webhookDeliveryRequestedV1.data.parse(row.envelope.data));
    expect(parsed.map((data) => data.subscription_id).sort()).toEqual([first, both].sort());
    for (const data of parsed) expect(data.event).toEqual(event);
  });

  it('appends nothing twice for the same source event and idempotency key', async () => {
    await subscribe(db, accountA, ['temari.lead.ingested.v1']);
    const event = envelope('temari.lead.ingested.v1', accountA);
    const key = `webhook.fanout:${event.id}`;

    expect(await executeCommand(db, 'webhook.fanout', { event }, context(key)))
      .toEqual({ deliveries: 1 });
    expect(await executeCommand(db, 'webhook.fanout', { event }, context(key)))
      .toEqual({ deliveries: 1 });
    expect(await deliveries(db)).toHaveLength(1);

    expect(await executeCommand(db, 'webhook.fanout', { event }, context(`webhook.fanout:${newId()}`)))
      .toEqual({ deliveries: 1 });
    expect(await deliveries(db)).toHaveLength(2);
  });

  it('never fans out an internal event', async () => {
    await subscribe(db, accountA, ['temari.auth.otp_requested.v1']);
    const event = envelope('temari.auth.otp_requested.v1', accountA, {
      email: 'broker@example.com',
      code: '123456',
      expires_at: '2026-12-04T00:10:00.000Z',
    });

    expect(await executeCommand(db, 'webhook.fanout', { event }, context()))
      .toEqual({ deliveries: 0 });
    expect(await deliveries(db)).toEqual([]);
  });

  it('is not callable with a user-scoped key', async () => {
    await subscribe(db, accountA, ['temari.lead.ingested.v1']);
    const ctx = { ...context(), actor: { type: 'api_key' as const, id: 'key_test' } };
    await expect(executeCommand(
      db,
      'webhook.fanout',
      { event: envelope('temari.lead.ingested.v1', accountA) },
      ctx,
    )).rejects.toBeInstanceOf(CommandError);
  });
});
