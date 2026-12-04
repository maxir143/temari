import type { MessageChannel } from '@temari/contracts';
import { and, eq, max } from 'drizzle-orm';
import { conversations, leadContacts } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import { normalizeEmail, normalizePhone } from '../leads/normalize.ts';
import type { Tx } from '../pipeline.ts';

export type Conversation = typeof conversations.$inferSelect;

function contactKind(channel: MessageChannel): 'phone' | 'email' {
  return channel === 'email' ? 'email' : 'phone';
}

export function normalizeAddress(raw: string, channel: MessageChannel, country: string): string {
  const value = channel === 'email'
    ? normalizeEmail(raw)
    : normalizePhone(raw, country);
  if (!value) throw new CommandError('invalid_input', 'invalid lead address');
  return value;
}

export async function primaryLeadAddress(
  tx: Tx,
  input: { accountId: string; leadId: string; channel: MessageChannel; country: string },
): Promise<string> {
  const kind = contactKind(input.channel);
  const [contact] = await tx
    .select({ value: leadContacts.value })
    .from(leadContacts)
    .where(and(
      eq(leadContacts.accountId, input.accountId),
      eq(leadContacts.leadId, input.leadId),
      eq(leadContacts.kind, kind),
      eq(leadContacts.isPrimary, true),
    ))
    .limit(1);
  if (!contact) throw new CommandError('invalid_input', `lead has no primary ${kind}`);
  return normalizeAddress(contact.value, input.channel, input.country);
}

/** Opt-out is per lead: the newest intent across all of the lead's conversations wins. */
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

export async function findLeadByAddress(
  tx: Tx,
  input: { accountId: string; channel: MessageChannel; address: string },
): Promise<string | null> {
  const [contact] = await tx
    .select({ leadId: leadContacts.leadId })
    .from(leadContacts)
    .where(and(
      eq(leadContacts.accountId, input.accountId),
      eq(leadContacts.kind, contactKind(input.channel)),
      eq(leadContacts.value, input.address),
    ))
    .limit(1);
  return contact?.leadId ?? null;
}

export async function findOrCreateConversation(
  tx: Tx,
  input: {
    accountId: string;
    leadId: string;
    channel: MessageChannel;
    connectionId: string;
    leadAddress: string;
  },
): Promise<Conversation> {
  const where = and(
    eq(conversations.accountId, input.accountId),
    eq(conversations.channel, input.channel),
    eq(conversations.leadAddress, input.leadAddress),
    eq(conversations.connectionId, input.connectionId),
  );

  const [existing] = await tx.select().from(conversations).where(where).limit(1);
  if (existing) return existing;

  const [inserted] = await tx
    .insert(conversations)
    .values({ id: newId(), ...input })
    .onConflictDoNothing({
      target: [
        conversations.accountId,
        conversations.channel,
        conversations.leadAddress,
        conversations.connectionId,
      ],
    })
    .returning();
  if (inserted) return inserted;

  const [raced] = await tx.select().from(conversations).where(where).limit(1);
  if (!raced) throw new CommandError('invalid_input', 'conversation not found');
  return raced;
}
