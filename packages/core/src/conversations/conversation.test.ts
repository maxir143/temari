import { desc, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Tx } from '../pipeline.ts';
import { executeCommand } from '../pipeline.ts';
import { conversations, messages } from '../db/schema.ts';
import { accountA, context, freshDb, seedLead, userActor } from './test-support.ts';
import { loadOrCreateSession } from './conversation.ts';

/**
 * Records the lock strength of every select, so the insert-conflict fallback path can be
 * checked without a real race: the second select is the one after a losing insert.
 */
function stubTx(existing: Record<string, unknown>) {
  const locks: Array<{ select: number; strength: unknown }> = [];
  let selects = 0;
  const select = () => {
    const index = ++selects;
    const rows = index === 1 ? [] : [existing];
    const query = {
      from: () => query,
      where: () => query,
      limit: () => query,
      for: (strength: unknown) => {
        locks.push({ select: index, strength });
        return query;
      },
      then: (resolve: (value: unknown) => unknown) => Promise.resolve(rows).then(resolve),
    };
    return query;
  };
  const conflicting = {
    values: () => conflicting,
    onConflictDoNothing: () => conflicting,
    returning: () => Promise.resolve([]),
  };
  return { tx: { select, insert: () => conflicting } as unknown as Tx, locks };
}

describe('loadOrCreateSession', () => {
  // Regression: the fallback re-select read the row unlocked, so a concurrent receive
  // could update `meta` between that read and our write and lose the other channel's route.
  it('locks the row it re-reads after losing the insert race', async () => {
    const { tx, locks } = stubTx({
      id: '018f0000-0000-7000-8000-0000000000c1',
      accountId: accountA,
      leadId: '018f0000-0000-7000-8000-0000000000c2',
      channel: 'chat', service: 'whatsapp',
      leadAddress: null,
      meta: {},
      optOutRequestedAt: null,
      lastInboundAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    await loadOrCreateSession(tx, { accountId: accountA, leadId: '018f0000-0000-7000-8000-0000000000c2' });

    expect(locks).toEqual([
      { select: 1, strength: 'update' },
      { select: 2, strength: 'update' },
    ]);
  });

  it('keeps both channel routes when two receives create the session at once', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    await Promise.all([
      executeCommand(
        db,
        'message.receive',
        { lead_id: leadId, body: 'Hola', channel: 'chat', service: 'whatsapp', lead_address: '+525512345678' },
        context(accountA, userActor),
      ),
      executeCommand(
        db,
        'message.receive',
        { lead_id: leadId, body: 'Hola por correo', channel: 'email', lead_address: 'ana@example.com' },
        context(accountA, userActor),
      ),
    ]);

    const [session] = await db.select().from(conversations).where(eq(conversations.leadId, leadId));
    expect(Object.keys(session!.meta.transport ?? {}).sort()).toEqual(['chat:whatsapp', 'email:']);
    const stored = await db
      .select({ channel: messages.channel, service: messages.service })
      .from(messages)
      .where(eq(messages.conversationId, session!.id))
      .orderBy(desc(messages.channel));
    expect(stored.map((row) => `${row.channel}:${row.service ?? ''}`).sort())
      .toEqual(['chat:whatsapp', 'email:']);
  });
});
