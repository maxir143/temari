import { describe, expect, it } from 'vitest';
import {
  accountA,
  accountB,
  assistantActor,
  context,
  freshDb,
  phone,
  seedLead,
  userActor,
} from './test-support.ts';
import { claimOutboundDelivery, loadOutboundDelivery } from './delivery.ts';
import { executeCommand } from '../pipeline.ts';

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
      .toMatchObject({ message: { id: reply.message_id, status: 'sent' } });
    expect(await loadOutboundDelivery(db, accountB, reply.message_id)).toBeNull();
  });
});

describe('claimOutboundDelivery pending opt-out intent', () => {
  // Regression: the claim rejected every queued message, so a human reply to a lead with
  // an unresolved "baja" was failed by the worker even though `message.reply` allows it.
  async function queuedWhatsappReply(actor: 'user' | 'assistant') {
    const db = await freshDb();
    const { leadId, connectionId } = await seedLead(db, { connectionSource: 'whatsapp' });
    const receive = (body: string, transportMessageId: string) => executeCommand(
      db,
      'message.receive',
      {
        lead_id: leadId,
        body,
        channel: 'whatsapp',
        connection_id: connectionId,
        transport_message_id: transportMessageId,
        lead_address: phone,
      },
      context(accountA, userActor),
    );
    await receive('Hola', 'wamid_1');
    const reply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Te ayudo' },
      context(accountA, actor === 'assistant' ? assistantActor : userActor),
    ) as { message_id: string };
    // The intent arrives after the reply queued: that is the only way it can coexist.
    await receive('baja', 'wamid_2');
    return { db, leadId, messageId: reply.message_id };
  }

  it('claims a human reply while an opt-out request is pending', async () => {
    const { db, messageId } = await queuedWhatsappReply('user');
    expect(await claimOutboundDelivery(db, accountA, messageId)).toBe('claimed');
  });

  it('answers opted_out for an assistant reply while an opt-out request is pending', async () => {
    const { db, messageId } = await queuedWhatsappReply('assistant');
    expect(await claimOutboundDelivery(db, accountA, messageId)).toBe('opted_out');
  });

  it('refuses a human reply once the lead opted out and the opt-out failed it', async () => {
    const { db, leadId, messageId } = await queuedWhatsappReply('user');
    await executeCommand(
      db,
      'lead.opt_out',
      { lead_id: leadId },
      context(accountA, userActor),
    );
    // A final opt-out blocks every sender: the queued message is already failed, so the
    // claim answers denied instead of opted_out.
    expect(await claimOutboundDelivery(db, accountA, messageId)).toBe('denied');
  });
});
