import { EventEnvelope } from '@temari/contracts';
import { newId, type Db } from '@temari/core';
import { schema } from '@temari/core/testing';
import { createTestDb } from '@temari/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createSimulatedOutbound } from './channels.ts';
import { createSubscribers } from './subscribers.ts';

const ACCOUNT = '018f0000-0000-7000-8000-00000000000a';
const OTHER = '018f0000-0000-7000-8000-00000000000b';
const LEAD_ADDRESS = '+52 55 5555 5501';

type Seed = { connectionId: string; conversationId: string; messageId: string };

async function seed(db: Db): Promise<Seed> {
  await db.insert(schema.accounts).values([
    { id: ACCOUNT, name: 'Broker', country: 'MX', timezone: 'America/Mexico_City' },
    { id: OTHER, name: 'Other', country: 'MX', timezone: 'America/Mexico_City' },
  ]);
  const leadId = newId();
  const connectionId = newId();
  const conversationId = newId();
  const messageId = newId();
  await db.insert(schema.leads).values({ id: leadId, accountId: ACCOUNT });
  await db.insert(schema.connections).values({
    id: connectionId, accountId: ACCOUNT, source: 'simulated',
    name: 'Simulated chat', status: 'active',
  });
  await db.insert(schema.conversations).values({
    id: conversationId, accountId: ACCOUNT, leadId, connectionId,
    channel: 'whatsapp', leadAddress: LEAD_ADDRESS,
  });
  await db.insert(schema.messages).values({
    id: messageId, accountId: ACCOUNT, conversationId, direction: 'outbound',
    body: 'Hola Ana', status: 'queued', sentBy: { type: 'assistant', id: 'assistant' },
  });
  return { connectionId, conversationId, messageId };
}

function envelope(row: Seed, account = ACCOUNT): EventEnvelope {
  return EventEnvelope.parse({
    specversion: '1.0', id: newId(),
    type: 'temari.message.outbound_requested.v1',
    source: `temari/accounts/${account}`,
    subject: `message/${row.messageId}`,
    time: '2026-12-03T00:00:00.000Z',
    data: {
      message_id: row.messageId, conversation_id: row.conversationId,
      channel: 'whatsapp', connection_id: row.connectionId,
    },
    temariactor: { type: 'system', id: 'worker' },
    temaricorrelation: 'cmd_test',
  });
}

describe('simulated outbound channel', () => {
  let db: Db;
  let row: Seed;

  beforeEach(async () => {
    db = await createTestDb();
    row = await seed(db);
  });

  async function message() {
    return (await db.select().from(schema.messages)).find((item) => item.id === row.messageId)!;
  }

  it('marks the message sent with a sim provider id and makes no network call', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('network must not be used');
    }) as unknown as typeof fetch;
    const subscribers = createSubscribers({
      db, mailer: { send: vi.fn() }, mappers: {}, fetchImpl,
    });

    await subscribers['temari.message.outbound_requested.v1']?.[0]!(envelope(row));
    await subscribers['temari.message.outbound_requested.v1']?.[1]!(envelope(row));

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await message()).toMatchObject({
      status: 'sent', providerMessageId: `sim:${row.messageId}`,
    });
  });

  it('does not send for another account or a non-simulated connection', async () => {
    const sender = createSimulatedOutbound({ db });
    await sender(envelope(row, OTHER));

    expect((await message()).status).toBe('queued');

    const twilioId = newId();
    await db.insert(schema.connections).values({
      id: twilioId, accountId: ACCOUNT, source: 'twilio',
      name: 'Twilio', status: 'active',
    });
    const wrong = EventEnvelope.parse({
      ...envelope(row), data: { ...(envelope(row).data as object), connection_id: twilioId },
    });
    await sender(wrong);

    expect((await message()).status).toBe('queued');
  });
});
