import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { accountA, context, freshDb, seedLead, systemActor } from '../conversations/test-support.ts';
import { conversations } from '../db/schema.ts';
import { executeCommand } from '../index.ts';

describe('conversation.ensure', () => {
  it('creates the session once and returns the same id on a second call', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const ctx = context(accountA, systemActor);

    const first = await executeCommand(db, 'conversation.ensure', {
      lead_id: leadId,
    }, ctx) as { conversation_id: string };
    const second = await executeCommand(db, 'conversation.ensure', {
      lead_id: leadId,
    }, ctx) as { conversation_id: string };

    expect(second.conversation_id).toBe(first.conversation_id);
    const rows = await db.select().from(conversations).where(eq(conversations.leadId, leadId));
    expect(rows).toHaveLength(1);
  });
});
