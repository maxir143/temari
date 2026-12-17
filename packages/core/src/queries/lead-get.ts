import { leadGet } from '@temari/contracts';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { activities, leadContacts, leadExternalRefs, leadInquiries, leads } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { QueryHandler } from './pipeline.ts';

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function propertyRef(value: unknown): string | null {
  const attributes = asRecord(value) ?? {};
  for (const key of ['property_ref', 'property_id']) {
    if (typeof attributes[key] === 'string') return attributes[key] as string;
  }
  return null;
}

export const leadGetHandler: QueryHandler = async (tx, input, ctx) => {
  const parsed = leadGet.input.parse(input);
  let leadId = parsed.lead_id;
  if (parsed.external) {
    const [ref] = await tx
      .select({ leadId: leadExternalRefs.leadId })
      .from(leadExternalRefs)
      .where(and(
        eq(leadExternalRefs.accountId, ctx.accountId),
        eq(leadExternalRefs.source, parsed.external.source),
        eq(leadExternalRefs.externalId, parsed.external.external_id),
      ))
      .limit(1);
    if (!ref) throw new CommandError('not_found', 'lead not found');
    leadId = ref.leadId;
  }
  if (!leadId) throw new CommandError('not_found', 'lead not found');

  const [lead] = await tx
    .select({
      id: leads.id,
      name: leads.name,
      stage: leads.stage,
      assistantState: leads.assistantState,
      attributes: leads.attributes,
      optOutRequested: sql<boolean>`exists (
        select 1 from "conversations" c
        where c.account_id = leads.account_id and c.lead_id = leads.id
          and c.opt_out_requested_at is not null
      )`,
      createdAt: leads.createdAt,
      updatedAt: leads.updatedAt,
    })
    .from(leads)
    .where(and(eq(leads.id, leadId), eq(leads.accountId, ctx.accountId)))
    .limit(1);
  if (!lead) throw new CommandError('not_found', 'lead not found');

  const [contacts, externalRefs, inquiries, appointments] = await Promise.all([
    tx.select({
      id: leadContacts.id,
      kind: leadContacts.kind,
      value: leadContacts.value,
      label: leadContacts.label,
      isPrimary: leadContacts.isPrimary,
      createdAt: leadContacts.createdAt,
    })
      .from(leadContacts)
      .where(and(
        eq(leadContacts.accountId, ctx.accountId),
        eq(leadContacts.leadId, lead.id),
      ))
      .orderBy(asc(leadContacts.createdAt), asc(leadContacts.id)),
    tx.select({
      source: leadExternalRefs.source,
      externalId: leadExternalRefs.externalId,
    })
      .from(leadExternalRefs)
      .where(and(
        eq(leadExternalRefs.accountId, ctx.accountId),
        eq(leadExternalRefs.leadId, lead.id),
      ))
      .orderBy(asc(leadExternalRefs.createdAt), asc(leadExternalRefs.id)),
    tx.select({
      id: leadInquiries.id,
      source: leadInquiries.source,
      attributes: leadInquiries.attributes,
      createdAt: leadInquiries.createdAt,
    })
      .from(leadInquiries)
      .where(and(
        eq(leadInquiries.accountId, ctx.accountId),
        eq(leadInquiries.leadId, lead.id),
      ))
      .orderBy(desc(leadInquiries.createdAt), desc(leadInquiries.id))
      .limit(20),
    tx.select({
      id: activities.id,
      status: activities.status,
      startsAt: activities.startsAt,
      endsAt: activities.endsAt,
      note: activities.note,
      userId: activities.userId,
    })
      .from(activities)
      .where(and(
        eq(activities.accountId, ctx.accountId),
        eq(activities.leadId, lead.id),
        eq(activities.kind, 'appointment'),
        eq(activities.status, 'scheduled'),
        sql`${activities.startsAt} >= now() - interval '1 day'`,
      ))
      .orderBy(asc(activities.startsAt), asc(activities.id)),
  ]);

  const attributes = asRecord(lead.attributes) ?? {};
  return {
    id: lead.id,
    name: lead.name,
    stage: lead.stage,
    assistant_state: lead.assistantState,
    opt_out_requested: lead.optOutRequested,
    primary_phone: contacts.find((contact) => contact.kind === 'phone' && contact.isPrimary)?.value ?? null,
    primary_email: contacts.find((contact) => contact.kind === 'email' && contact.isPrimary)?.value ?? null,
    created_at: lead.createdAt.toISOString(),
    updated_at: lead.updatedAt.toISOString(),
    contacts: contacts.map((contact) => ({
      id: contact.id,
      kind: contact.kind,
      value: contact.value,
      label: contact.label,
      is_primary: contact.isPrimary,
      created_at: contact.createdAt.toISOString(),
    })),
    external_refs: externalRefs.map((ref) => ({
      source: ref.source,
      external_id: ref.externalId,
    })),
    qualification: asRecord(attributes.qualification),
    inquiries: inquiries.map((inquiry) => ({
      id: inquiry.id,
      source: inquiry.source,
      created_at: inquiry.createdAt.toISOString(),
      property_ref: propertyRef(inquiry.attributes),
    })),
    appointments: appointments.map((appointment) => ({
      id: appointment.id,
      status: appointment.status,
      starts_at: appointment.startsAt.toISOString(),
      ends_at: appointment.endsAt?.toISOString() ?? null,
      note: appointment.note,
      user_id: appointment.userId,
    })),
  };
};
