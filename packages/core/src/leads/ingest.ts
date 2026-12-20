import { leadIngest } from '@temari/contracts';
import { and, eq, or } from 'drizzle-orm';
import type { z } from 'zod';
import { accounts, leadContacts, leadExternalRefs, leadInquiries, leads } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import type { CommandContext, EmittedEvent, Tx } from '../pipeline.ts';
import { normalizeEmail, normalizePhone } from './normalize.ts';

type Input = z.infer<typeof leadIngest.input>;
type NormalizedContact = { kind: 'phone' | 'email'; value: string; label?: string };
type Result = { output: { lead_id: string; created: boolean }; events: EmittedEvent[] };

/** What a matched lead gets from the new inquiry: nothing (`merge`), only its blanks, or the new values. */
export type IngestStrategy = 'merge' | 'fill_blanks' | 'overwrite';

/** Fill or overwrite a matched lead; contacts are added, never removed or edited. */
async function applyStrategy(
  tx: Tx,
  accountId: string,
  leadId: string,
  input: Input,
  contacts: NormalizedContact[],
  strategy: IngestStrategy,
): Promise<void> {
  const [lead] = await tx
    .select({ name: leads.name, attributes: leads.attributes })
    .from(leads)
    .where(eq(leads.id, leadId))
    .limit(1);
  if (!lead) return;

  const stored = await tx
    .select({ kind: leadContacts.kind, value: leadContacts.value })
    .from(leadContacts)
    .where(and(eq(leadContacts.accountId, accountId), eq(leadContacts.leadId, leadId)));
  const held = new Set(stored.map((contact) => `${contact.kind}:${contact.value}`));
  let fresh = contacts.filter((contact) => !held.has(`${contact.kind}:${contact.value}`));
  if (fresh.length > 0) {
    // A contact may already belong to another lead in this account: the unique key is
    // (account, kind, value), so it cannot be copied onto this one.
    const owned = await tx
      .select({ kind: leadContacts.kind, value: leadContacts.value })
      .from(leadContacts)
      .where(and(
        eq(leadContacts.accountId, accountId),
        or(...fresh.map((contact) => and(
          eq(leadContacts.kind, contact.kind),
          eq(leadContacts.value, contact.value),
        ))),
      ));
    const taken = new Set(owned.map((contact) => `${contact.kind}:${contact.value}`));
    fresh = fresh.filter((contact) => !taken.has(`${contact.kind}:${contact.value}`));
  }
  if (fresh.length > 0) {
    const firstPhone = stored.some((contact) => contact.kind === 'phone')
      ? null
      : fresh.find((contact) => contact.kind === 'phone');
    const firstEmail = stored.some((contact) => contact.kind === 'email')
      ? null
      : fresh.find((contact) => contact.kind === 'email');
    await tx.insert(leadContacts).values(fresh.map((contact) => ({
      id: newId(),
      accountId,
      leadId,
      kind: contact.kind,
      value: contact.value,
      label: contact.label ?? null,
      isPrimary: contact === firstPhone || contact === firstEmail,
    })));
  }

  const patch: { name?: string; attributes?: Record<string, unknown>; updatedAt?: Date } = {};
  const currentName = lead.name ?? null;
  const name = input.name ?? null;
  if (strategy === 'overwrite' && name !== null && name !== currentName) patch.name = name;
  if (strategy === 'fill_blanks' && !currentName && name) patch.name = name;

  const attributes = { ...(lead.attributes as Record<string, unknown>) };
  for (const [key, value] of Object.entries(input.attributes ?? {})) {
    if (value === null || value === undefined) continue;
    const current = attributes[key];
    const empty = current === null || current === undefined || current === '';
    if (strategy === 'overwrite' || empty) attributes[key] = value;
  }
  if (JSON.stringify(attributes) !== JSON.stringify(lead.attributes)) {
    patch.attributes = attributes;
  }

  if (Object.keys(patch).length > 0) {
    await tx.update(leads)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(leads.id, leadId));
  }
}

export async function ingestLead(
  tx: Tx,
  input: Input,
  ctx: CommandContext,
  strategy: IngestStrategy = 'merge',
): Promise<Result> {
  const accountId = ctx.accountId;
  if (!accountId) throw new CommandError('forbidden');

  const [account] = await tx
    .select({ country: accounts.country })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .limit(1);
  if (!account) throw new CommandError('forbidden');

  const contacts: NormalizedContact[] = [];
  const seen = new Set<string>();
  for (const contact of input.contacts) {
    const value = contact.kind === 'phone'
      ? normalizePhone(contact.value, account.country)
      : normalizeEmail(contact.value);
    if (!value) continue;

    const key = `${contact.kind}:${value}`;
    if (seen.has(key)) continue;
    seen.add(key);
    contacts.push(
      contact.label
        ? { kind: contact.kind, value, label: contact.label }
        : { kind: contact.kind, value },
    );
  }
  if (contacts.length === 0) throw new CommandError('invalid_input', 'no valid contact');

  const matches = await tx
    .select({ leadId: leadContacts.leadId, kind: leadContacts.kind })
    .from(leadContacts)
    .where(or(...contacts.map((contact) => and(
      eq(leadContacts.accountId, accountId),
      eq(leadContacts.kind, contact.kind),
      eq(leadContacts.value, contact.value),
    ))));

  const external = input.external ?? null;
  const [externalRef] = external
    ? await tx
      .select({ leadId: leadExternalRefs.leadId })
      .from(leadExternalRefs)
      .where(and(
        eq(leadExternalRefs.accountId, accountId),
        eq(leadExternalRefs.source, external.source),
        eq(leadExternalRefs.externalId, external.external_id),
      ))
      .limit(1)
    : [];

  const phoneMatch = matches.find((match) => match.kind === 'phone');
  const emailMatch = matches.find((match) => match.kind === 'email');
  const inquiryId = newId();
  const inquiry = {
    id: inquiryId,
    accountId,
    source: input.source,
    sourceRef: input.source_ref ?? null,
    inboundRecordId: input.inbound_record_id ?? null,
    attributes: input.attributes ?? {},
  };

  if (!externalRef && !phoneMatch && !emailMatch) {
    const leadId = newId();
    await tx.insert(leads).values({
      id: leadId,
      accountId,
      name: input.name ?? null,
      replyUntil: input.reply_until === undefined ? null : new Date(input.reply_until),
      context: input.context ?? null,
      consent: input.consent ?? {},
      attributes: input.attributes ?? {},
    });

    const firstPhone = contacts.find((contact) => contact.kind === 'phone');
    const firstEmail = contacts.find((contact) => contact.kind === 'email');
    await tx.insert(leadContacts).values(contacts.map((contact) => ({
      id: newId(),
      accountId,
      leadId,
      kind: contact.kind,
      value: contact.value,
      label: contact.label ?? null,
      isPrimary: contact === firstPhone || contact === firstEmail,
    })));
    if (external) {
      await tx.insert(leadExternalRefs).values({
        id: newId(),
        accountId,
        leadId,
        source: external.source,
        externalId: external.external_id,
      });
    }
    await tx.insert(leadInquiries).values({ ...inquiry, leadId, conflictLeadIds: [] });

    return {
      output: { lead_id: leadId, created: true },
      events: [{
        type: 'temari.lead.ingested.v1',
        accountId,
        subject: `lead/${leadId}`,
        data: { lead_id: leadId, source: input.source, source_ref: input.source_ref },
      }],
    };
  }

  const leadId = externalRef?.leadId ?? phoneMatch?.leadId ?? emailMatch!.leadId;
  const conflictLeadIds = [...new Set(
    matches.map((match) => match.leadId).filter((id) => id !== leadId),
  )];
  if (strategy !== 'merge') {
    await applyStrategy(tx, accountId, leadId, input, contacts, strategy);
  }
  if (input.reply_until !== undefined || input.context !== undefined) {
    await tx.update(leads)
      .set({
        ...(input.reply_until === undefined ? {} : { replyUntil: new Date(input.reply_until) }),
        ...(input.context === undefined ? {} : { context: input.context }),
      })
      .where(eq(leads.id, leadId));
  }
  if (external && !externalRef) {
    await tx.insert(leadExternalRefs).values({
      id: newId(),
      accountId,
      leadId,
      source: external.source,
      externalId: external.external_id,
    });
  }
  await tx.insert(leadInquiries).values({ ...inquiry, leadId, conflictLeadIds });

  return {
    output: { lead_id: leadId, created: false },
    events: [{
      type: 'temari.lead.reinquired.v1',
      accountId,
      subject: `lead/${leadId}`,
      data: {
        lead_id: leadId,
        inquiry_id: inquiryId,
        source: input.source,
        source_ref: input.source_ref,
        conflict_lead_ids: conflictLeadIds,
      },
    }],
  };
}
