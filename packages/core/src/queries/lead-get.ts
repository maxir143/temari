import { leadGet } from '@temari/contracts';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import {
  activities, conversations, leadContacts, leadExternalRefs, leadInquiries, leadInterests, leadQuestions,
  leads, properties,
} from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { QueryHandler } from './pipeline.ts';

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export const leadGetHandler: QueryHandler = async (tx, input, ctx) => {
  const parsed = leadGet.input.parse(input);
  let leadId = parsed.lead_id;
  if (parsed.ref_source !== undefined && parsed.ref_id !== undefined) {
    const [ref] = await tx
      .select({ leadId: leadExternalRefs.leadId })
      .from(leadExternalRefs)
      .where(and(
        eq(leadExternalRefs.accountId, ctx.accountId),
        eq(leadExternalRefs.source, parsed.ref_source),
        eq(leadExternalRefs.externalId, parsed.ref_id),
      ))
      .limit(1);
    if (!ref) throw new CommandError('not_found', 'lead not found');
    leadId = ref.leadId;
  }
  if (!leadId) throw new CommandError('not_found', 'lead not found');

  const includeMetadata = parsed.include_metadata === true;
  const [lead] = await tx
    .select({
      id: leads.id,
      name: leads.name,
      playbook: leads.playbook,
      agentName: leads.agentName,
      anchorPropertyId: leads.anchorPropertyId,
      language: leads.language,
      timezone: leads.timezone,
      scopeTags: leads.scopeTags,
      scopePropertyId: leads.scopePropertyId,
      stage: leads.stage,
      assistantState: leads.assistantState,
      qualification: leads.qualification,
      metadata: leads.metadata,
      refSource: leads.refSource,
      refId: leads.refId,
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

  const [contacts, externalRefs, inquiries, appointments, calls, interests, questions, session] = await Promise.all([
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
      createdAt: leadExternalRefs.createdAt,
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
      refSource: leadInquiries.refSource,
      refId: leadInquiries.refId,
      metadata: leadInquiries.metadata,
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
      propertyId: activities.propertyId,
      propertyName: properties.name,
      note: activities.note,
      refSource: activities.refSource,
      refId: activities.refId,
    })
      .from(activities)
      .leftJoin(properties, and(
        eq(properties.id, activities.propertyId),
        eq(properties.accountId, ctx.accountId),
      ))
      .where(and(
        eq(activities.accountId, ctx.accountId),
        eq(activities.leadId, lead.id),
        eq(activities.kind, 'appointment'),
        eq(activities.status, 'scheduled'),
        sql`${activities.startsAt} >= now() - interval '1 day'`,
      ))
      .orderBy(asc(activities.startsAt), asc(activities.id)),
    tx.select({
      id: activities.id,
      startsAt: activities.startsAt,
      endsAt: activities.endsAt,
      direction: activities.direction,
      performedBy: activities.performedBy,
      note: activities.note,
      refSource: activities.refSource,
      refId: activities.refId,
    })
      .from(activities)
      .where(and(
        eq(activities.accountId, ctx.accountId),
        eq(activities.leadId, lead.id),
        eq(activities.kind, 'call'),
      ))
      .orderBy(desc(activities.startsAt), desc(activities.id))
      .limit(20),
    tx.select({
      propertyId: leadInterests.propertyId,
      name: properties.name,
      interestedAt: leadInterests.interestedAt,
      offeredAt: leadInterests.offeredAt,
    })
      .from(leadInterests)
      .innerJoin(properties, and(
        eq(properties.id, leadInterests.propertyId),
        eq(properties.accountId, ctx.accountId),
      ))
      .where(and(
        eq(leadInterests.accountId, ctx.accountId),
        eq(leadInterests.leadId, lead.id),
      ))
      .orderBy(
        desc(sql`greatest(coalesce(${leadInterests.interestedAt}, '-infinity'::timestamptz), coalesce(${leadInterests.offeredAt}, '-infinity'::timestamptz))`),
        desc(leadInterests.propertyId),
      )
      .limit(10),
    tx.select({
      id: leadQuestions.id,
      messageId: leadQuestions.messageId,
      propertyId: leadQuestions.propertyId,
      missing: leadQuestions.missing,
      createdAt: leadQuestions.createdAt,
      answer: leadQuestions.answer,
      answeredAt: leadQuestions.answeredAt,
      handedOffAt: leadQuestions.handedOffAt,
    })
      .from(leadQuestions)
      .where(and(
        eq(leadQuestions.accountId, ctx.accountId),
        eq(leadQuestions.leadId, lead.id),
      ))
      .orderBy(desc(leadQuestions.createdAt), desc(leadQuestions.id))
      .limit(10),
    tx.select({
      tags: conversations.tags,
      listening: conversations.listening,
      handoffNote: conversations.handoffNote,
      handoffNoteAt: conversations.handoffNoteAt,
    })
      .from(conversations)
      .where(and(
        eq(conversations.accountId, ctx.accountId),
        eq(conversations.leadId, lead.id),
      ))
      .limit(1),
  ]);

  return {
    id: lead.id,
    name: lead.name,
    playbook: lead.playbook ?? 'default',
    agent_name: lead.agentName,
    anchor_property_id: lead.anchorPropertyId,
    language: lead.language,
    timezone: lead.timezone,
    scope: { tags: lead.scopeTags, property_id: lead.scopePropertyId },
    stage: lead.stage,
    assistant_state: lead.assistantState,
    opt_out_requested: lead.optOutRequested,
    listening: lead.assistantState === 'handoff' && session[0]?.listening === true,
    handoff_note: lead.assistantState === 'handoff'
      && session[0]?.handoffNote != null
      && session[0]?.handoffNoteAt != null
      ? { text: session[0].handoffNote, at: session[0].handoffNoteAt.toISOString() }
      : null,
    tags: session[0]?.tags ?? [],
    primary_phone: contacts.find((contact) => contact.kind === 'phone' && contact.isPrimary)?.value ?? null,
    primary_email: contacts.find((contact) => contact.kind === 'email' && contact.isPrimary)?.value ?? null,
    ref_source: lead.refSource,
    ref_id: lead.refId,
    ...(includeMetadata ? { metadata: lead.metadata } : {}),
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
      ref_source: ref.source,
      ref_id: ref.externalId,
      created_at: ref.createdAt.toISOString(),
    })),
    qualification: asRecord(lead.qualification),
    inquiries: inquiries.map((inquiry) => ({
      id: inquiry.id,
      source: inquiry.source,
      ref_source: inquiry.refSource,
      ref_id: inquiry.refId,
      ...(includeMetadata ? { metadata: inquiry.metadata } : {}),
      created_at: inquiry.createdAt.toISOString(),
    })),
    appointments: appointments.map((appointment) => ({
      id: appointment.id,
      status: appointment.status,
      starts_at: appointment.startsAt.toISOString(),
      ends_at: appointment.endsAt?.toISOString() ?? null,
      property_id: appointment.propertyId ?? null,
      property_name: appointment.propertyName ?? null,
      note: appointment.note,
      ref_source: appointment.refSource,
      ref_id: appointment.refId,
    })),
    interests: interests.map((interest) => ({
      property_id: interest.propertyId,
      name: interest.name,
      interested_at: interest.interestedAt?.toISOString() ?? null,
      offered_at: interest.offeredAt?.toISOString() ?? null,
    })),
    questions: questions.map((question) => ({
      question_id: question.id,
      message_id: question.messageId,
      property_id: question.propertyId,
      missing: question.missing,
      created_at: question.createdAt.toISOString(),
      answer: question.answer,
      answered_at: question.answeredAt?.toISOString() ?? null,
      handed_off_at: question.handedOffAt?.toISOString() ?? null,
    })),
    calls: calls.map((call) => ({
      activity_id: call.id,
      started_at: call.startsAt.toISOString(),
      ended_at: call.endsAt?.toISOString() ?? null,
      duration_seconds: call.endsAt === null
        ? null
        : Math.round((call.endsAt.getTime() - call.startsAt.getTime()) / 1000),
      direction: call.direction as 'inbound' | 'outbound' | null,
      performed_by: call.performedBy,
      note: call.note,
      ref_source: call.refSource,
      ref_id: call.refId,
    })),
  };
};
