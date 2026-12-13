import { describe, expect, it } from 'vitest';
import { accountA, accountB, context, freshDb, seedLead, userActor } from './test-support.ts';
import { loadOutboundDelivery } from './delivery.ts';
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
