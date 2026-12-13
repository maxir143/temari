import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { accountA, context, freshDb, seedLead, userActor } from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { conversations, messages } from '../db/schema.ts';
import { executeCommand } from '../pipeline.ts';

async function channelsOf(db: Db, conversationId: string) {
  const rows = await db
    .select({ channel: messages.channel })
    .from(messages)
    .where(eq(messages.conversationId, conversationId));
  const [session] = await db
    .select({ channel: conversations.channel })
    .from(conversations)
    .where(eq(conversations.id, conversationId));
  // Created in the same millisecond is possible: compare the set, not the order.
  return {
    messageChannels: rows.map((row) => row.channel).sort(),
    conversationChannel: session?.channel,
  };
}

describe('message.receive channel', () => {
  it('stores each message with its own channel and keeps the first-seen one on the session', async () => {
    const db = await freshDb();

    const { leadId } = await seedLead(db);

    const first = await executeCommand(
      db, 'message.receive', { lead_id: leadId, body: 'Hola', channel: 'internal' },
      context(accountA, userActor),
    ) as { conversation_id: string };
    const second = await executeCommand(
      db, 'message.receive', { lead_id: leadId, body: 'Hola por WhatsApp', channel: 'whatsapp' },
      context(accountA, userActor),
    ) as { conversation_id: string };

    expect(second.conversation_id).toBe(first.conversation_id);
    expect(await channelsOf(db, first.conversation_id)).toEqual({
      messageChannels: ['internal', 'whatsapp'],
      conversationChannel: 'internal',
    });
  });
});
