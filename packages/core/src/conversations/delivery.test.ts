import { describe, expect, it } from 'vitest';
import {
  accountA,
  accountB,
  apiKeyActor,
  assistantActor,
  context,
  freshDb,
  phone,
  seedLead,
  userActor,
} from './test-support.ts';
import { claimOutboundDelivery, loadOutboundDelivery } from './delivery.ts';
import { executeCommand } from '../pipeline.ts';
import { messages } from '../db/schema.ts';

// A reply replies on the channel the lead last wrote on, so an inbound opens the session
// and the queued message; `optsOutAfter` adds the unresolved "baja" the claim must see.
async function queuedWhatsappReply(
  actor: 'api_key' | 'assistant',
  optsOutAfter = false,
) {
  const db = await freshDb();
  const { leadId, connectionId } = await seedLead(db, { connectionSource: 'whatsapp' });
  const receive = (body: string, refId: string) => executeCommand(
    db,
    'message.receive',
    {
      lead_id: leadId,
      body,
      channel: 'whatsapp',
      connection_id: connectionId,
      ref_source: 'whatsapp',
      ref_id: refId,
      lead_address: phone,
    },
    context(accountA, apiKeyActor),
  );
  await receive('Hola', 'wamid_1');
  const reply = await executeCommand(
    db,
    'message.reply',
    { lead_id: leadId, body: 'Te ayudo' },
    context(accountA, actor === 'assistant' ? assistantActor : apiKeyActor),
  ) as { message_id: string };
  // The intent arrives after the reply queued: that is the only way it can coexist.
  if (optsOutAfter) await receive('baja', 'wamid_2');
  return { db, leadId, messageId: reply.message_id };
}

describe('loadOutboundDelivery', () => {
  // Regression: an unscoped read under RLS saw no row, so the worker let every
  // reply queue forever until the send lane's circuit breaker opened.
  it('returns the stored message for its account and nothing for another account', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const reply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Hola de vuelta' },
      context(accountA, userActor),
    ) as { message_id: string };

    expect(await loadOutboundDelivery(db, accountA, reply.message_id))
      .toMatchObject({ message: { id: reply.message_id, status: 'queued' } });
    expect(await loadOutboundDelivery(db, accountB, reply.message_id)).toBeNull();
  });
});

describe('claimOutboundDelivery', () => {
  // The claim carries the route and the body: the sender needs both, and a read in a
  // second transaction could throw after the claim committed, stranding the message in
  // `sending` with nothing left to dispatch it.
  it('claims and returns what the sender needs, for its own account only', async () => {
    const { db, messageId } = await queuedWhatsappReply('api_key');

    expect(await claimOutboundDelivery(db, accountA, messageId)).toMatchObject({
      result: 'claimed',
      delivery: {
        message: { id: messageId, body: 'Te ayudo', channel: 'whatsapp' },
        conversation: { channel: 'whatsapp' },
      },
    });
    // RLS scoping: another tenant sees no such message, and the claim already took it.
    expect(await claimOutboundDelivery(db, accountB, messageId))
      .toEqual({ result: 'denied' });
  });

  it('leaves the message queued when anything in the claim transaction throws', async () => {
    const { db, messageId } = await queuedWhatsappReply('api_key');
    // Throws after the claim's work, the way a load error inside the transaction would.
    const failing = new Proxy(db, {
      get(target, property) {
        if (property === 'transaction') {
          return async (fn: (tx: unknown) => Promise<unknown>) =>
            target.transaction(async (tx) => {
              await fn(tx);
              throw new Error('load failed');
            });
        }
        const value = Reflect.get(target, property);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });

    await expect(claimOutboundDelivery(failing, accountA, messageId))
      .rejects.toThrow('load failed');

    // Rolled back: the outbox retry finds it claimable instead of stuck in `sending`.
    const row = (await db.select().from(messages)).find((message) => message.id === messageId);
    expect(row).toMatchObject({ status: 'queued' });
  });
});

describe('claimOutboundDelivery pending opt-out intent', () => {
  // Regression: the claim rejected every queued message, so a human reply to a lead with
  // an unresolved "baja" was failed by the worker even though `message.reply` allows it.
  it('claims a human reply while an opt-out request is pending', async () => {
    const { db, messageId } = await queuedWhatsappReply('api_key', true);
    expect(await claimOutboundDelivery(db, accountA, messageId))
      .toMatchObject({ result: 'claimed' });
  });

  it('answers opted_out for an assistant reply while an opt-out request is pending', async () => {
    const { db, messageId } = await queuedWhatsappReply('assistant', true);
    expect(await claimOutboundDelivery(db, accountA, messageId))
      .toEqual({ result: 'opted_out' });
  });

  it('refuses a human reply once the lead opted out and the opt-out failed it', async () => {
    const { db, leadId, messageId } = await queuedWhatsappReply('api_key', true);
    await executeCommand(
      db,
      'lead.opt_out',
      { lead_id: leadId },
      context(accountA, userActor),
    );
    // A final opt-out blocks every sender: the queued message is already failed, so the
    // claim answers denied instead of opted_out.
    expect(await claimOutboundDelivery(db, accountA, messageId)).toEqual({ result: 'denied' });
  });
});
