import { leadIngest } from '@temari/contracts';
import { and, eq, or } from 'drizzle-orm';
import type { z } from 'zod';
import { accounts, leadContacts, leadInquiries, leads } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import type { CommandContext, EmittedEvent, Tx } from '../pipeline.ts';
import { normalizeEmail, normalizePhone } from './normalize.ts';

type Input = z.infer<typeof leadIngest.input>;
type NormalizedContact = { kind: 'phone' | 'email'; value: string; label?: string };
type Result = { output: { lead_id: string; created: boolean }; events: EmittedEvent[] };

export async function ingestLead(tx: Tx, input: Input, ctx: CommandContext): Promise<Result> {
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

  if (!phoneMatch && !emailMatch) {
    const leadId = newId();
    await tx.insert(leads).values({
      id: leadId,
      accountId,
      name: input.name ?? null,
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

  const leadId = phoneMatch?.leadId ?? emailMatch!.leadId;
  const conflictLeadIds = [...new Set(
    matches.map((match) => match.leadId).filter((id) => id !== leadId),
  )];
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
