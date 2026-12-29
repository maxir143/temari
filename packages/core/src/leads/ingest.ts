import { leadIngest } from '@temari/contracts';
import { and, eq, or } from 'drizzle-orm';
import type { z } from 'zod';
import { accounts, assistantConfigs, conversations, leadContacts, leadExternalRefs, leadInquiries, leads, properties } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import { cleanMetadata, mergeMetadata } from '../metadata.ts';
import type { CommandContext, EmittedEvent, Tx } from '../pipeline.ts';
import { pickPin } from '../conversations/conversation.ts';
import { mergeQualification } from '../commands/lead-qualify.ts';
import { pickPrimaryContacts } from './contacts.ts';
import { normalizeEmail, normalizePhone } from './normalize.ts';

type Input = z.input<typeof leadIngest.input>;
type NormalizedContact = { kind: 'phone' | 'email'; value: string; label?: string };
type Result = { output: { lead_id: string; created: boolean }; events: EmittedEvent[] };
type LeadRef = { source: string; id: string };

/** What a matched lead gets from the new inquiry: new metadata only (`append`), only its blanks, or the new values. */
export type IngestStrategy = 'append' | 'fill_blanks' | 'overwrite';

type StoredLead = {
  name: string | null;
  metadata: Record<string, unknown>;
  refSource: string | null;
  refId: string | null;
  playbook: string | null;
  agentName: string | null;
};

/** Fill or overwrite a matched lead; contacts are added, never removed or edited. */
async function applyStrategy(
  tx: Tx,
  accountId: string,
  leadId: string,
  lead: StoredLead,
  input: Input,
  contacts: NormalizedContact[],
  strategy: IngestStrategy,
  ref: LeadRef | null,
  leadRefPolicy: 'first' | 'latest',
  anchorPropertyId: string | null,
): Promise<{ refSource: string | null; refId: string | null }> {
  const patch: {
    name?: string;
    metadata?: Record<string, unknown>;
    refSource?: string | null;
    refId?: string | null;
    anchorPropertyId?: string;
    updatedAt?: Date;
  } = {};
  if (anchorPropertyId !== null) patch.anchorPropertyId = anchorPropertyId;

  if (strategy !== 'append') {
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
      const primary = pickPrimaryContacts(stored, fresh);
      await tx.insert(leadContacts).values(fresh.map((contact) => ({
        id: newId(),
        accountId,
        leadId,
        kind: contact.kind,
        value: contact.value,
        label: contact.label ?? null,
        isPrimary: primary.has(contact),
      })));
    }

    const currentName = lead.name ?? null;
    const name = input.name ?? null;
    if (strategy === 'overwrite' && name !== null && name !== currentName) patch.name = name;
    if (strategy === 'fill_blanks' && !currentName && name) patch.name = name;
  }

  const metadata = mergeMetadata(lead.metadata, input.metadata ?? {});
  if (JSON.stringify(metadata) !== JSON.stringify(lead.metadata)) patch.metadata = metadata;

  let refSource = lead.refSource;
  let refId = lead.refId;
  if (ref && (leadRefPolicy === 'latest' || (lead.refSource === null && lead.refId === null))) {
    if (lead.refSource !== ref.source || lead.refId !== ref.id) {
      patch.refSource = ref.source;
      patch.refId = ref.id;
    }
    refSource = ref.source;
    refId = ref.id;
  }

  if (Object.keys(patch).length > 0) {
    await tx.update(leads)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(leads.id, leadId));
  }
  return { refSource, refId };
}

/** A property by id or by host ref, resolved in the account. */
async function resolveProperty(
  tx: Tx,
  accountId: string,
  anchor: NonNullable<Input['property']>,
): Promise<string> {
  const where = 'property_id' in anchor
    ? and(eq(properties.accountId, accountId), eq(properties.id, anchor.property_id))
    : and(
      eq(properties.accountId, accountId),
      eq(properties.refSource, anchor.ref_source),
      eq(properties.refId, anchor.ref_id),
    );
  const [property] = await tx
    .select({ id: properties.id })
    .from(properties)
    .where(where)
    .limit(1);
  if (!property) throw new CommandError('invalid_input', 'property not found');
  return property.id;
}

export async function ingestLead(
  tx: Tx,
  input: Input,
  ctx: CommandContext,
  strategy: IngestStrategy = 'append',
): Promise<Result> {
  const accountId = ctx.accountId;
  if (!accountId) throw new CommandError('forbidden');

  const [account] = await tx
    .select({ country: accounts.country, leadRefPolicy: accounts.leadRefPolicy })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .limit(1);
  if (!account) throw new CommandError('forbidden');

  if (input.playbook !== undefined && input.playbook !== 'default') {
    const [active] = await tx
      .select({ id: assistantConfigs.id })
      .from(assistantConfigs)
      .where(and(
        eq(assistantConfigs.accountId, accountId),
        eq(assistantConfigs.playbook, input.playbook),
        eq(assistantConfigs.isActive, true),
      ))
      .limit(1);
    if (!active) throw new CommandError('invalid_input', 'playbook not found');
  }
  const storedPlaybook = input.playbook === undefined || input.playbook === 'default'
    ? null
    : input.playbook;

  const anchorPropertyId = input.property === undefined
    ? null
    : await resolveProperty(tx, accountId, input.property);
  // Undefined keeps the stored scope; null or an object replaces it whole.
  const scope = input.scope === undefined
    ? undefined
    : {
      tags: input.scope?.tags ?? [],
      propertyId: input.scope?.property === undefined
        ? null
        : await resolveProperty(tx, accountId, input.scope.property),
    };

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

  const ref: LeadRef | null = input.ref_source !== undefined && input.ref_id !== undefined
    ? { source: input.ref_source, id: input.ref_id }
    : null;
  const [externalRef] = ref
    ? await tx
      .select({ leadId: leadExternalRefs.leadId })
      .from(leadExternalRefs)
      .where(and(
        eq(leadExternalRefs.accountId, accountId),
        eq(leadExternalRefs.source, ref.source),
        eq(leadExternalRefs.externalId, ref.id),
      ))
      .limit(1)
    : [];

  const phoneMatch = matches.find((match) => match.kind === 'phone');
  const emailMatch = matches.find((match) => match.kind === 'email');
  const matchedLeadId = externalRef?.leadId ?? phoneMatch?.leadId ?? emailMatch?.leadId ?? null;
  // Lock the matched lead before any child write: a merge deleting it in between
  // makes the child FK fail and the command replay onto the survivor.
  const [stored] = matchedLeadId === null
    ? []
    : await tx
      .select({
        name: leads.name,
        metadata: leads.metadata,
        refSource: leads.refSource,
        refId: leads.refId,
        playbook: leads.playbook,
        agentName: leads.agentName,
        qualification: leads.qualification,
      })
      .from(leads)
      .where(and(eq(leads.id, matchedLeadId), eq(leads.accountId, accountId)))
      .limit(1)
      .for('update');
  // Same rules and budget check as lead.qualify; the saved fields become a lead.qualified event.
  const qualified = input.qualification === undefined
    ? null
    : mergeQualification(stored?.qualification ?? {}, input.qualification);
  const qualifiedEvent = (leadId: string, refSource: string | null, refId: string | null): EmittedEvent[] => (
    qualified === null
      ? []
      : [{
        type: 'temari.lead.qualified.v1',
        accountId,
        subject: `lead/${leadId}`,
        data: { lead_id: leadId, ref_source: refSource, ref_id: refId, fields: qualified.fields },
      }]
  );
  const inquiryId = newId();
  const inquiry = {
    id: inquiryId,
    accountId,
    source: input.source,
    refSource: ref?.source ?? null,
    refId: ref?.id ?? null,
    inboundRecordId: input.inbound_record_id ?? null,
    metadata: cleanMetadata(input.metadata),
  };

  if (matchedLeadId === null) {
    const leadId = newId();
    const metadata = mergeMetadata({}, input.metadata ?? {});
    await tx.insert(leads).values({
      id: leadId,
      accountId,
      name: input.name ?? null,
      playbook: storedPlaybook,
      agentName: input.agent_name ?? null,
      anchorPropertyId,
      language: input.language ?? null,
      timezone: input.timezone ?? null,
      scopeTags: scope?.tags ?? [],
      scopePropertyId: scope?.propertyId ?? null,
      qualification: (qualified?.qualification ?? {}) as typeof leads.$inferInsert.qualification,
      replyUntil: input.reply_until === undefined ? null : new Date(input.reply_until),
      context: input.context ?? null,
      metadata,
      refSource: ref?.source ?? null,
      refId: ref?.id ?? null,
    });

    const primary = pickPrimaryContacts([], contacts);
    await tx.insert(leadContacts).values(contacts.map((contact) => ({
      id: newId(),
      accountId,
      leadId,
      kind: contact.kind,
      value: contact.value,
      label: contact.label ?? null,
      isPrimary: primary.has(contact),
    })));
    if (ref) {
      await tx.insert(leadExternalRefs).values({
        id: newId(),
        accountId,
        leadId,
        source: ref.source,
        externalId: ref.id,
      });
    }
    await tx.insert(leadInquiries).values({ ...inquiry, leadId, conflictLeadIds: [] });

    return {
      output: { lead_id: leadId, created: true },
      events: [{
        type: 'temari.lead.ingested.v1',
        accountId,
        subject: `lead/${leadId}`,
        data: {
          lead_id: leadId,
          source: input.source,
          ref_source: ref?.source ?? null,
          ref_id: ref?.id ?? null,
          ...(input.first_contact === undefined ? {} : { first_contact: input.first_contact }),
          ...(input.lead_waiting === undefined ? {} : { lead_waiting: input.lead_waiting }),
        },
      }, ...qualifiedEvent(leadId, ref?.source ?? null, ref?.id ?? null)],
    };
  }

  const leadId = matchedLeadId;
  const conflictLeadIds = [...new Set(
    matches.map((match) => match.leadId).filter((id) => id !== leadId),
  )];
  const lead: StoredLead = stored ?? {
    name: null, metadata: {}, refSource: null, refId: null, playbook: null, agentName: null,
  };
  const writtenRef = await applyStrategy(
    tx,
    accountId,
    leadId,
    lead,
    input,
    contacts,
    strategy,
    ref,
    account.leadRefPolicy,
    anchorPropertyId,
  );
  if (input.agent_name !== undefined && input.agent_name !== lead.agentName) {
    await tx.update(leads)
      .set({ agentName: input.agent_name, updatedAt: new Date() })
      .where(eq(leads.id, leadId));
  }
  const currentPlaybook = lead.playbook ?? 'default';
  const playbookChanged = input.playbook !== undefined && input.playbook !== currentPlaybook;
  if (playbookChanged) {
    await tx.update(leads)
      .set({ playbook: storedPlaybook, updatedAt: new Date() })
      .where(eq(leads.id, leadId));
    const [session] = await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(and(
        eq(conversations.accountId, accountId),
        eq(conversations.leadId, leadId),
      ))
      .limit(1);
    if (session) {
      const assistantConfigId = await pickPin(tx, accountId, input.playbook!);
      await tx.update(conversations)
        .set({ assistantConfigId, updatedAt: new Date() })
        .where(eq(conversations.id, session.id));
    }
  }
  if (input.language !== undefined || input.timezone !== undefined || scope !== undefined || qualified !== null) {
    await tx.update(leads)
      .set({
        ...(input.language === undefined ? {} : { language: input.language }),
        ...(input.timezone === undefined ? {} : { timezone: input.timezone }),
        ...(scope === undefined ? {} : { scopeTags: scope.tags, scopePropertyId: scope.propertyId }),
        ...(qualified === null
          ? {}
          : { qualification: qualified.qualification as typeof leads.$inferInsert.qualification }),
        updatedAt: new Date(),
      })
      .where(eq(leads.id, leadId));
  }
  if (input.reply_until !== undefined || input.context !== undefined) {
    await tx.update(leads)
      .set({
        ...(input.reply_until === undefined ? {} : { replyUntil: new Date(input.reply_until) }),
        ...(input.context === undefined ? {} : { context: input.context }),
      })
      .where(eq(leads.id, leadId));
  }
  if (ref && !externalRef) {
    await tx.insert(leadExternalRefs).values({
      id: newId(),
      accountId,
      leadId,
      source: ref.source,
      externalId: ref.id,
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
        ref_source: writtenRef.refSource,
        ref_id: writtenRef.refId,
        conflict_lead_ids: conflictLeadIds,
      },
    }, ...qualifiedEvent(leadId, writtenRef.refSource, writtenRef.refId)],
  };
}
