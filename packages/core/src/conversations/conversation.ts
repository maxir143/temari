import type { ConversationMeta, MessageChannel } from '@temari/contracts';
import { and, eq, max } from 'drizzle-orm';
import { conversations } from '../db/schema.ts';
import { newId } from '../ids.ts';
import type { Tx } from '../pipeline.ts';

export type Conversation = typeof conversations.$inferSelect;

/**
 * One session per lead: the whole conversation lives in a single row, so a transport
 * adapting over it later adds `channel` and `meta` instead of splitting the history.
 */
export async function loadOrCreateSession(
  tx: Tx,
  input: {
    accountId: string;
    leadId: string;
    channel?: MessageChannel;
    meta?: ConversationMeta;
  },
): Promise<Conversation> {
  const where = and(
    eq(conversations.accountId, input.accountId),
    eq(conversations.leadId, input.leadId),
  );
  // Locked so two overlapping receives serialize their `meta` (per-channel route) writes.
  const [existing] = await tx.select().from(conversations).where(where).limit(1).for('update');
  if (existing) return existing;

  const [inserted] = await tx
    .insert(conversations)
    .values({
      id: newId(),
      accountId: input.accountId,
      leadId: input.leadId,
      channel: input.channel ?? 'internal',
      connectionId: null,
      leadAddress: null,
      meta: input.meta ?? {},
    })
    .onConflictDoNothing({ target: [conversations.accountId, conversations.leadId] })
    .returning();
  if (inserted) return inserted;

  // Locked like the first read: without it two overlapping receives could both read
  // `meta` here and the later write would drop the other channel's route.
  const [raced] = await tx.select().from(conversations).where(where).limit(1).for('update');
  if (!raced) throw new Error('session not found after insert');
  return raced;
}

/** Opt-out is per lead: the newest intent across the lead's session wins. */
export async function latestOptOutRequestedAt(
  tx: Tx,
  input: { accountId: string; leadId: string },
): Promise<Date | null> {
  const [row] = await tx
    .select({ value: max(conversations.optOutRequestedAt) })
    .from(conversations)
    .where(and(
      eq(conversations.accountId, input.accountId),
      eq(conversations.leadId, input.leadId),
    ));
  return row?.value ?? null;
}
