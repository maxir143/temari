import { z } from 'zod';
import { Email, Language, LeadSource, MetadataPatch, PropertyTag, RefId, RefSource, withRefPair } from '../common.ts';
import { isTimeZone, PlaybookName } from './assistant-config.ts';
import { qualificationPatch } from './assistant.ts';

export const IngestStrategy = z.enum(['append', 'fill_blanks', 'overwrite']);
export type IngestStrategy = z.infer<typeof IngestStrategy>;

/** A property by id or by host ref, resolved in the account. */
const PropertyRef = z.union([
  z.object({ property_id: z.uuid() }),
  z.object({ ref_source: RefSource, ref_id: RefId }),
]);

const LeadName = z.string().trim().max(200);
const ContactName = z.string().trim().min(1).max(200);

export const ContactFieldStatus = z.enum(['saved', 'unchanged']);
export const ContactNameStatus = z.enum(['saved', 'unchanged', 'kept']);

export const leadIngest = {
  name: 'lead.ingest',
  description: 'Call when an inquiry arrives from a channel or import. Matches leads by normalized phone or email, so repeats update that lead instead of duplicating it; on_duplicate picks append (default), fill_blanks or overwrite.',
  input: withRefPair(z.object({
    name: LeadName.optional(),
    contacts: z
      .array(
        z.object({
          kind: z.enum(['phone', 'email']),
          value: z.string().trim().min(1).max(254),
          label: z.string().trim().min(1).max(40).optional(),
        }),
      )
      .min(1)
      .max(10),
    source: LeadSource,
    ref_source: RefSource.optional(),
    ref_id: RefId.optional(),
    inbound_record_id: z.uuid().optional(),
    /** Free text from the host rendered to the assistant as data. */
    context: z.string().trim().min(1).max(4000).optional().describe(
      'Free text from the host (listing, price, URL, what the visitor saw), rendered to the assistant as data.',
    ),
    playbook: PlaybookName.optional().describe(
      'Assistant playbook slug for this lead\'s entry point; absent keeps the lead\'s current playbook, and a new lead uses default.',
    ),
    agent_name: z.string().trim().min(1).max(60).optional().describe(
      'Assistant name for this lead\'s conversation; absent keeps the current one.',
    ),
    property: PropertyRef.optional().describe(
      'Property anchor for this lead, by id or by host ref, resolved in the account; absent leaves the anchor unchanged.',
    ),
    scope: z.object({
      tags: z.array(PropertyTag).min(1).max(10).optional(),
      property: PropertyRef.optional(),
    }).refine((value) => value.tags !== undefined || value.property !== undefined, {
      message: 'scope needs tags or property',
    }).nullable().optional().describe(
      'Chat scope: tags limit the homes the assistant may show (any of them), property limits it to that home and its units. Replaces the whole stored scope; null clears it; absent keeps it.',
    ),
    language: Language.optional().describe(
      'Language the lead writes in. Absent keeps the stored value.',
    ),
    timezone: z.string().refine(isTimeZone, 'timezone must be an IANA name').nullable().optional().describe(
      'IANA zone the lead is in; the chat writes hours in it before the agent\'s zone. Absent keeps the stored value; null clears it.',
    ),
    qualification: qualificationPatch.optional().describe(
      'Qualification saved in the same write as the inquiry, with the same rules as lead.qualify.',
    ),
    /** Per-lead first-contact override; absent follows the account setting. */
    first_contact: z.boolean().optional(),
    lead_waiting: z.boolean().optional().describe(
      'The lead is looking at the chat now. Carried on the ingested event.',
    ),
    metadata: MetadataPatch.optional(),
    on_duplicate: IngestStrategy.optional(),
    /** Host send window; absent leaves the stored value unchanged. */
    reply_until: z.iso.datetime({ offset: true }).optional(),
  })),
  output: z.object({ lead_id: z.uuid(), created: z.boolean() }),
} as const;

export const leadTrash = {
  name: 'lead.trash',
  description: 'Call when a lead must leave the funnel. Moves it to the trash stage with a required reason; only lead.reopen brings it back to new.',
  input: z.object({
    lead_id: z.uuid(),
    reason: z.string().trim().min(1).max(500),
  }),
  output: z.object({ lead_id: z.uuid() }),
} as const;

export const leadDiscard = {
  name: 'lead.discard',
  description: 'Call when the offered property is not a match; moves the lead to the discarded stage with a required reason and stops the assistant.',
  input: z.object({
    lead_id: z.uuid(),
    reason: z.string().trim().min(1).max(500),
  }),
  output: z.object({ lead_id: z.uuid() }),
} as const;

export const leadReopen = {
  name: 'lead.reopen',
  description: 'Call to return a trashed lead to the new stage. Only works from trash; leads in other stages are rejected.',
  input: z.object({ lead_id: z.uuid() }),
  output: z.object({ lead_id: z.uuid() }),
} as const;

export const leadContactSaveFields = z.object({
  name: ContactName.optional(),
  email: Email.optional(),
});

export const leadContactSave = {
  name: 'lead.contact_save',
  description: 'Call when the lead gives a name or email in chat. Saves what the lead wrote without overwriting an existing name, and refuses an address held by another lead.',
  input: leadContactSaveFields.extend({ lead_id: z.uuid() }).refine(
    (value) => value.name !== undefined || value.email !== undefined,
    { message: 'at least one of name or email is required' },
  ),
  output: z.object({
    lead_id: z.uuid(),
    name: ContactNameStatus.optional(),
    email: ContactFieldStatus.optional(),
  }),
} as const;

export const leadInterestSave = {
  name: 'lead.interest_save',
  description: 'Call when a lead shows interest in a property or a property is offered to them. Sets the time for one kind and keeps the other; emits no event.',
  input: z.object({
    lead_id: z.uuid(),
    property_id: z.uuid(),
    kind: z.enum(['interested', 'offered']),
  }),
  output: z.object({
    lead_id: z.uuid(),
    property_id: z.uuid(),
  }),
} as const;

export const leadQuestionSave = {
  name: 'lead.question_save',
  description: 'Call when you told the lead a person will confirm a fact you do not have. Saves the open question once per lead, property and wording; repeats return the stored id and emit nothing.',
  input: z.object({
    lead_id: z.uuid(),
    message_id: z.uuid(),
    property_id: z.uuid().nullable().optional(),
    missing: z.string().trim().min(1).max(500),
  }),
  output: z.object({
    question_id: z.uuid(),
    status: z.enum(['saved', 'repeated']),
  }),
} as const;

export const leadQuestionAnswer = {
  name: 'lead.question_answer',
  description: 'Call when a person answers an open question the assistant saved. Stores the answer for the assistant and sends nothing to the lead; a second answer replaces the first.',
  input: z.object({
    question_id: z.uuid(),
    answer: z.string().trim().min(1).max(1000),
  }),
  output: z.object({
    question_id: z.uuid(),
    status: z.enum(['saved', 'unchanged']),
  }),
} as const;

export const LeadLogCategory = z.enum([
  'home_viewed',
  'search',
  'email_sent',
  'email_clicked',
  'email_opened',
  'deal_won',
  'deal_lost',
]);
export type LeadLogCategory = z.infer<typeof LeadLogCategory>;

export const leadLog = {
  name: 'lead.log',
  description: 'Call to record one host-reported action on a lead, such as a home view, search, email event or closed deal. Stores context only; no event, reply or lead change, and a repeated ref returns the stored entry.',
  input: withRefPair(z.object({
    lead_id: z.uuid(),
    category: LeadLogCategory,
    occurred_at: z.iso.datetime({ offset: true }),
    property_ids: z.array(z.uuid())
      .max(20)
      .refine((ids) => new Set(ids).size === ids.length, { message: 'property_ids must be unique' })
      .optional(),
    summary: z.string().trim().min(1).max(300).optional(),
    metadata: MetadataPatch.optional(),
    ref_source: RefSource.optional(),
    ref_id: RefId.optional(),
  })).refine(
    (value) => (value.property_ids?.length ?? 0) > 0 || value.summary !== undefined,
    { message: 'at least one of property_ids or summary is required', path: ['summary'] },
  ),
  output: z.object({ log_id: z.uuid(), created: z.boolean() }),
} as const;

export const leadMerge = {
  name: 'lead.merge',
  description: 'Call when a host discovers two leads are the same person. Folds merged_lead_id into lead_id, which survives, moves every contact, message, visit and ref, and keeps the old id resolvable to it. This cannot be undone.',
  input: z.object({
    lead_id: z.uuid(),
    merged_lead_id: z.uuid(),
  }),
  output: z.object({ lead_id: z.uuid() }),
} as const;

export const leadPurge = {
  name: 'lead.purge',
  description: 'Call to erase a lead and its conversation, messages, activities, log and queued or failed events for a data-deletion request. Cannot be undone. Inbound records of the lead keep their row with the personal data cleared.',
  input: z.object({ lead_id: z.uuid() }),
  output: z.object({ lead_id: z.uuid(), purged: z.literal(true) }),
} as const;
