import type { MessageChannel } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { accounts, leadContacts } from '../db/schema.ts';
import type { Tx } from '../pipeline.ts';
import { normalizeEmail, normalizePhone } from '../leads/normalize.ts';

export type ContactKind = 'phone' | 'email';

/** Which contact a channel's address is. `internal` has no transport address. */
export function channelContactKind(channel: MessageChannel): ContactKind | null {
  if (channel === 'email') return 'email';
  if (channel === 'whatsapp' || channel === 'sms' || channel === 'voice') return 'phone';
  return null;
}

/** The same normalization `lead.ingest` applies, so an address matches by exact value. */
export function normalizeContactAddress(
  kind: ContactKind,
  address: string,
  country: string,
): string | null {
  return kind === 'email' ? normalizeEmail(address) : normalizePhone(address, country);
}

export type ResolvedAddress = { leadId: string; address: string };

/**
 * The transport knows an address, not a lead id: resolve it through `leads.contacts`.
 * A null result means the caller ingests the lead first.
 */
export async function resolveLeadByAddress(
  tx: Tx,
  input: { accountId: string; channel: MessageChannel; address: string },
): Promise<ResolvedAddress | null> {
  const kind = channelContactKind(input.channel);
  if (!kind) return null;

  const [account] = await tx
    .select({ country: accounts.country })
    .from(accounts)
    .where(eq(accounts.id, input.accountId))
    .limit(1);
  if (!account) return null;

  const address = normalizeContactAddress(kind, input.address, account.country);
  if (!address) return null;

  const [contact] = await tx
    .select({ leadId: leadContacts.leadId })
    .from(leadContacts)
    .where(and(
      eq(leadContacts.accountId, input.accountId),
      eq(leadContacts.kind, kind),
      eq(leadContacts.value, address),
    ))
    .limit(1);
  return contact ? { leadId: contact.leadId, address } : null;
}
