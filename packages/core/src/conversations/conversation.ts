import type { ConversationMeta, MessageChannel } from '@temari/contracts';
import { and, asc, eq, max, sql } from 'drizzle-orm';
import { accounts, assistantConfigs, conversations, leads } from '../db/schema.ts';
import { newId } from '../ids.ts';
import type { Tx } from '../pipeline.ts';

/**
 * Round-robin over one playbook's active versions ordered by version: the
 * per-account cursor advances once per real pick, so every active version gets an
 * even share of new leads. No active version → null pin (built-in defaults).
 * shortcut: shared cursor across playbooks makes splits only roughly even inside a
 * playbook, add a per-playbook cursor when A/B results need strict splits.
 */
export async function pickPin(
  tx: Tx,
  accountId: string,
  playbook: string,
): Promise<string | null> {
  const active = await tx.select({ id: assistantConfigs.id })
    .from(assistantConfigs)
    .where(and(
      eq(assistantConfigs.accountId, accountId),
      eq(assistantConfigs.playbook, playbook),
      eq(assistantConfigs.isActive, true),
    ))
    .orderBy(asc(assistantConfigs.version));
  if (active.length === 0) return null;
  const [row] = await tx.update(accounts)
    .set({ assistantRrCursor: sql`${accounts.assistantRrCursor} + 1` })
    .where(eq(accounts.id, accountId))
    .returning({ cursor: accounts.assistantRrCursor });
  return active![((row?.cursor ?? 1) - 1) % active!.length]!.id;
}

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
    service?: string | null;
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
      channel: input.channel ?? 'chat',
      service: input.service ?? null,
      leadAddress: null,
      meta: input.meta ?? {},
    })
    .onConflictDoNothing({ target: [conversations.accountId, conversations.leadId] })
    .returning();
  if (inserted) {
    // The pin is picked only after the insert wins, so a lost race never advances the cursor.
    const [lead] = await tx.select({ playbook: leads.playbook })
      .from(leads)
      .where(eq(leads.id, input.leadId))
      .limit(1);
    const assistantConfigId = await pickPin(tx, input.accountId, lead?.playbook ?? 'default');
    if (assistantConfigId) {
      const [pinned] = await tx.update(conversations)
        .set({ assistantConfigId })
        .where(eq(conversations.id, inserted.id))
        .returning();
      return pinned!;
    }
    return inserted;
  }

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
