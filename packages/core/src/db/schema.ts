import type {
  Actor, AssistantKnobs, ConversationMeta, ConversationTag, CsvFileTestSummary, CsvMapping, EventEnvelope, LeadLogCategory, MediaLink,
  MessageCategory, MessageMeta, MessageReaction, MessageVersion, SecretMetadata, ZoneMember, qualificationFields,
} from '@temari/contracts';
import type { z } from 'zod';
import { sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import {
  pgPolicy,
  pgRole,
  bigint,
  boolean,
  check,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

// Role is created by docker/postgres-init and security.sql; drizzle only references it.
const appRole = pgRole('temari_app').existing();

/** Tenant backstop: rows visible and writable only for the account in `app.account_id`. */
const tenantIsolation = () => {
  const own = sql`account_id = nullif(current_setting('app.account_id', true), '')::uuid`;
  return pgPolicy('tenant_isolation', { for: 'all', to: appRole, using: own, withCheck: own });
};

export const accounts = pgTable('accounts', {
  id: uuid('id').primaryKey(),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  country: text('country').notNull(),
  timezone: text('timezone').notNull(),
  firstContact: text('first_contact').$type<'auto' | 'off'>().notNull().default('off'),
  humanReply: text('human_reply').$type<'stop_assistant' | 'require_stop'>().notNull().default('stop_assistant'),
  leadRefPolicy: text('lead_ref_policy').$type<'first' | 'latest'>().notNull().default('first'),
  visitCapacity: integer('visit_capacity').notNull().default(1),
  assistantRrCursor: integer('assistant_rr_cursor').notNull().default(0),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  refSource: text('ref_source'),
  refId: text('ref_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check('accounts_country_check', sql`${t.country} in ('MX', 'ES')`),
  check('accounts_first_contact_check', sql`${t.firstContact} in ('auto', 'off')`),
  check('accounts_human_reply_check', sql`${t.humanReply} in ('stop_assistant', 'require_stop')`),
  check('accounts_lead_ref_policy_check', sql`${t.leadRefPolicy} in ('first', 'latest')`),
  check('accounts_visit_capacity_check', sql`${t.visitCapacity} between 1 and 50`),
  check('accounts_ref_pair_check', sql`(${t.refSource} is null) = (${t.refId} is null)`),
  unique('accounts_ref_key').on(t.refSource, t.refId),
]);

/** One versioned set of assistant knobs per account; immutable except by overwrite. */
export const assistantConfigs = pgTable('assistant_configs', {
  id: uuid('id').primaryKey(),
  accountId: uuid('account_id').notNull().references(() => accounts.id),
  version: integer('version').notNull(),
  playbook: text('playbook').notNull().default('default'),
  goal: text('goal').notNull(),
  tone: text('tone'),
  requiredFields: text('required_fields').array().notNull(),
  handoffOn: text('handoff_on').array().notNull(),
  pace: text('pace').notNull(),
  scheduling: text('scheduling').notNull(),
  offers: text('offers').notNull(),
  followUp: text('follow_up').notNull().default('standard'),
  handoffMessageMode: text('handoff_message_mode').notNull().default('off'),
  handoffMessage: text('handoff_message'),
  opener: text('opener').notNull().default('assistant'),
  offerScope: text('offer_scope').notNull().default('inventory'),
  afterHandoff: text('after_handoff').notNull().default('listen'),
  agentName: text('agent_name'),
  presentation: text('presentation'),
  followUpCustom: jsonb('follow_up_custom').$type<NonNullable<AssistantKnobs['follow_up_custom']>>(),
  paceCustom: jsonb('pace_custom').$type<NonNullable<AssistantKnobs['pace_custom']>>(),
  noticeMinutes: integer('notice_minutes'),
  quietHours: jsonb('quiet_hours').$type<NonNullable<AssistantKnobs['quiet_hours']>>(),
  language: text('language'),
  timezone: text('timezone'),
  country: text('country'),
  calendar: text('calendar'),
  meetingModes: text('meeting_modes').array().notNull().default(['in_person']),
  inventoryTags: text('inventory_tags').array().notNull().default([]),
  hostServers: text('host_servers').array(),
  isActive: boolean('is_active').notNull().default(false),
  createdBy: jsonb('created_by').$type<Actor>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  tenantIsolation(),
  check(
    'assistant_configs_goal_check',
    sql`${t.goal} in ('book_visit', 'qualify_only', 'qualify_then_handoff')`,
  ),
  check(
    'assistant_configs_tone_check',
    sql`${t.tone} is null or ${t.tone} in ('warm', 'neutral', 'formal')`,
  ),
  check(
    'assistant_configs_required_fields_check',
    sql`${t.requiredFields} <@ array['budget','zone','timing','property_type','operation']::text[]`,
  ),
  check(
    'assistant_configs_handoff_on_check',
    sql`${t.handoffOn} <@ array['price_negotiation','financing','complaint','legal']::text[]`,
  ),
  check(
    'assistant_configs_pace_check',
    sql`${t.pace} in ('compact', 'standard', 'extended')`,
  ),
  check(
    'assistant_configs_scheduling_check',
    sql`${t.scheduling} in ('same_day', 'next_day', 'planned')`,
  ),
  check(
    'assistant_configs_offers_check',
    sql`${t.offers} in ('one', 'three', 'five', 'full_day')`,
  ),
  check(
    'assistant_configs_follow_up_check',
    sql`${t.followUp} in ('off', 'gentle', 'standard')`,
  ),
  check(
    'assistant_configs_handoff_message_mode_check',
    sql`${t.handoffMessageMode} in ('off', 'budget', 'always')`,
  ),
  check(
    'assistant_configs_opener_check',
    sql`${t.opener} in ('assistant', 'lead')`,
  ),
  check(
    'assistant_configs_offer_scope_check',
    sql`${t.offerScope} in ('inventory', 'listing')`,
  ),
  check(
    'assistant_configs_after_handoff_check',
    sql`${t.afterHandoff} in ('listen', 'off')`,
  ),
  check(
    'assistant_configs_handoff_message_check',
    sql`${t.handoffMessageMode} = 'off' or (${t.handoffMessage} is not null and char_length(${t.handoffMessage}) between 1 and 500)`,
  ),
  check('assistant_configs_language_check', sql`${t.language} is null or ${t.language} in ('es', 'en')`),
  check('assistant_configs_country_check', sql`${t.country} is null or ${t.country} in ('MX', 'ES')`),
  check('assistant_configs_calendar_check', sql`${t.calendar} is null or ${t.calendar} ~ '^[a-z0-9_]{1,40}$'`),
  check(
    'assistant_configs_meeting_modes_check',
    sql`${t.meetingModes} <@ array['in_person','online']::text[] and cardinality(${t.meetingModes}) >= 1`,
  ),
  check('assistant_configs_inventory_tags_check', sql`cardinality(${t.inventoryTags}) <= 10`),
  check('assistant_configs_host_servers_check', sql`${t.hostServers} is null or cardinality(${t.hostServers}) <= 10`),
  check('assistant_configs_version_check', sql`${t.version} >= 1`),
  check('assistant_configs_playbook_check', sql`${t.playbook} ~ '^[a-z0-9_]{1,40}$'`),
  check('assistant_configs_required_fields_nonempty_check', sql`cardinality(${t.requiredFields}) >= 1`),
  unique('assistant_configs_account_version_key').on(t.accountId, t.version),
  index('assistant_configs_account_playbook_active_idx').on(t.accountId, t.playbook, t.isActive),
]);

/** A commercial umbrella grouping root properties; it carries no property fields. */
export const projects = pgTable('projects', {
  id: uuid('id').primaryKey(),
  accountId: uuid('account_id').notNull().references(() => accounts.id),
  name: text('name').notNull(),
  description: text('description'),
  developerName: text('developer_name'),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  refSource: text('ref_source'),
  refId: text('ref_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  tenantIsolation(),
  check('projects_ref_pair_check', sql`(${t.refSource} is null) = (${t.refId} is null)`),
  unique('projects_account_ref_key').on(t.accountId, t.refSource, t.refId),
  index('projects_account_id_idx').on(t.accountId),
]);

/** Account-owned location alias or group of places the assistant resolves in search. */
export const zones = pgTable('zones', {
  id: uuid('id').primaryKey(),
  accountId: uuid('account_id').notNull().references(() => accounts.id),
  name: text('name').notNull(),
  aliases: text('aliases').array().notNull().default([]),
  members: jsonb('members').$type<ZoneMember[]>().notNull(),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  refSource: text('ref_source'),
  refId: text('ref_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  tenantIsolation(),
  check('zones_name_length_check', sql`char_length(${t.name}) between 1 and 80`),
  check('zones_aliases_count_check', sql`cardinality(${t.aliases}) <= 20`),
  check(
    'zones_members_shape_check',
    sql`jsonb_typeof(${t.members}) = 'array' and jsonb_array_length(${t.members}) between 1 and 100`,
  ),
  check('zones_ref_pair_check', sql`(${t.refSource} is null) = (${t.refId} is null)`),
  unique('zones_account_ref_key').on(t.accountId, t.refSource, t.refId),
  index('zones_account_id_idx').on(t.accountId),
]);

/** Per-account label overrides for vocabulary keys in one locale. */
export const accountVocabulary = pgTable('account_vocabulary', {
  id: uuid('id').primaryKey(),
  accountId: uuid('account_id').notNull().references(() => accounts.id),
  locale: text('locale').notNull(),
  key: text('key').notNull(),
  label: text('label').notNull(),
  plural: text('plural'),
  aliases: text('aliases').array().notNull().default([]),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  tenantIsolation(),
  check(
    'account_vocabulary_locale_check',
    sql`${t.locale} in ('en', 'en-GB', 'es-MX', 'es-ES')`,
  ),
  unique('account_vocabulary_account_locale_key_key').on(t.accountId, t.locale, t.key),
]);

export const knowledgeNotes = pgTable('knowledge_notes', {
  id: uuid('id').primaryKey(),
  accountId: uuid('account_id')
    .notNull()
    .references(() => accounts.id),
  title: text('title').notNull(),
  body: text('body').notNull(),
  topic: text('topic').$type<'general' | 'complaint' | 'legal'>().notNull().default('general'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  tenantIsolation(),
  check('knowledge_notes_topic_check', sql`${t.topic} in ('general', 'complaint', 'legal')`),
  index('knowledge_notes_account_updated_at_idx').on(t.accountId, t.updatedAt),
]);

/** A named calendar: timezone and capacity; its hours are agent_availability rows. Null on a row means the account default calendar. */
export const calendars = pgTable('calendars', {
  id: uuid('id').primaryKey(),
  accountId: uuid('account_id').notNull().references(() => accounts.id),
  name: text('name').notNull(),
  timezone: text('timezone').notNull(),
  visitCapacity: integer('visit_capacity').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  tenantIsolation(),
  check('calendars_name_check', sql`${t.name} ~ '^[a-z0-9_]{1,40}$'`),
  check('calendars_visit_capacity_check', sql`${t.visitCapacity} between 1 and 50`),
  unique('calendars_account_name_key').on(t.accountId, t.name),
]);

export const agentAvailability = pgTable('agent_availability', {
  id: uuid('id').primaryKey(),
  accountId: uuid('account_id')
    .notNull()
    .references(() => accounts.id),
  // Null means the account default calendar.
  calendarId: uuid('calendar_id').references(() => calendars.id),
  weekday: smallint('weekday').notNull(),
  startMinute: integer('start_minute').notNull(),
  endMinute: integer('end_minute').notNull(),
  timezone: text('timezone').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  tenantIsolation(),
  check('agent_availability_weekday_check', sql`${t.weekday} between 0 and 6`),
  check('agent_availability_start_minute_check', sql`${t.startMinute} between 0 and 1440`),
  check('agent_availability_end_minute_check', sql`${t.endMinute} between 0 and 1440`),
  check('agent_availability_range_check', sql`${t.startMinute} < ${t.endMinute}`),
  unique('agent_availability_account_calendar_weekday_start_key').on(
    t.accountId, t.calendarId, t.weekday, t.startMinute,
  ).nullsNotDistinct(),
]);

export const apiKeys = pgTable('api_keys', {
  id: uuid('id').primaryKey(),
  accountId: uuid('account_id')
    .notNull()
    .references(() => accounts.id),
  name: text('name').notNull(),
  prefix: text('prefix').notNull(),
  keyHash: text('key_hash').notNull().unique(),
  scopes: text('scopes').array().notNull(),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    key: text('key').notNull(),
    command: text('command').notNull(),
    inputHash: text('input_hash').notNull(),
    result: jsonb('result').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [tenantIsolation(), primaryKey({ columns: [t.accountId, t.key] })],
);

export const leads = pgTable('leads', {
  id: uuid('id').primaryKey(),
  accountId: uuid('account_id')
    .notNull()
    .references(() => accounts.id),
  name: text('name'),
  // Assistant playbook for this lead; null means the default playbook.
  playbook: text('playbook'),
  // Per-lead assistant name override; null keeps the pinned config name.
  agentName: text('agent_name'),
  // Host-anchored property for the lead; null means no anchor.
  anchorPropertyId: uuid('anchor_property_id').references(() => properties.id),
  // Host-declared language; null until the lead or the host says one.
  language: text('language').$type<'es' | 'en'>(),
  // IANA zone the lead is in; null until the lead or the host says one. The chat's own zone wins over the agent's.
  timezone: text('timezone'),
  // Scope: the chat only sees properties with these tags, or the one property; empty means no scope.
  scopeTags: text('scope_tags').array().notNull().default([]),
  scopePropertyId: uuid('scope_property_id').references(() => properties.id),
  stage: text('stage').notNull().default('new'),
  assistantState: text('assistant_state').notNull().default('active'),
  assistantRunId: uuid('assistant_run_id'),
  assistantRunUntil: timestamp('assistant_run_until', { withTimezone: true }),
  // Host send window: past it the assistant sends nothing. Null = no limit.
  replyUntil: timestamp('reply_until', { withTimezone: true }),
  // Host context from ingestion (listing, price, URL); data for the assistant.
  context: text('context'),
  qualification: jsonb('qualification').$type<z.infer<typeof qualificationFields>>().notNull().default({}),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  refSource: text('ref_source'),
  refId: text('ref_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  tenantIsolation(),
  check('leads_language_check', sql`${t.language} is null or ${t.language} in ('es', 'en')`),
  check('leads_playbook_check', sql`${t.playbook} is null or ${t.playbook} ~ '^[a-z0-9_]{1,40}$'`),
  check('leads_stage_check', sql`${t.stage} in ('new', 'contacted', 'appointment', 'trash', 'discarded')`),
  check(
    'leads_assistant_state_check',
    sql`${t.assistantState} in ('active', 'paused', 'handoff', 'opted_out')`,
  ),
  check('leads_ref_pair_check', sql`(${t.refSource} is null) = (${t.refId} is null)`),
  index('leads_account_updated_id_idx').on(t.accountId, t.updatedAt, t.id),
  index('leads_name_trgm_idx').using('gin', sql`${t.name} gin_trgm_ops`),
]);

/** Old lead id to the survivor id; ids only, so the mapping outlives the merged lead row. */
export const leadMerges = pgTable('lead_merges', {
  accountId: uuid('account_id')
    .notNull()
    .references(() => accounts.id),
  mergedLeadId: uuid('merged_lead_id').notNull(),
  leadId: uuid('lead_id')
    .notNull()
    .references(() => leads.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  tenantIsolation(),
  primaryKey({ columns: [t.accountId, t.mergedLeadId] }),
]);

export const activities = pgTable('activities', {
  id: uuid('id').primaryKey(),
  accountId: uuid('account_id')
    .notNull()
    .references(() => accounts.id),
  leadId: uuid('lead_id')
    .references(() => leads.id),
  propertyId: uuid('property_id')
    .references(() => properties.id),
  kind: text('kind').notNull(),
  mode: text('mode').notNull().default('in_person'),
  meetingUrl: text('meeting_url'),
  // Null means the account default calendar.
  calendarId: uuid('calendar_id').references(() => calendars.id),
  status: text('status').notNull(),
  outcome: text('outcome'),
  startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
  endsAt: timestamp('ends_at', { withTimezone: true }),
  note: text('note'),
  performedBy: text('performed_by'),
  direction: text('direction'),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  refSource: text('ref_source'),
  refId: text('ref_id'),
  createdBy: jsonb('created_by').$type<Actor>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  tenantIsolation(),
  check('activities_kind_check', sql`${t.kind} in ('call', 'appointment', 'notification')`),
  check('activities_lead_kind_check', sql`${t.kind} = 'appointment' or ${t.leadId} is not null`),
  check('activities_property_kind_check', sql`${t.kind} = 'appointment' or ${t.propertyId} is null`),
  check('activities_mode_check', sql`${t.mode} in ('in_person', 'online')`),
  check('activities_mode_kind_check', sql`${t.mode} = 'in_person' or ${t.kind} = 'appointment'`),
  check('activities_status_check', sql`${t.status} in ('scheduled', 'done', 'cancelled')`),
  check('activities_outcome_check', sql`${t.outcome} is null or ${t.outcome} in ('held', 'no_show')`),
  check(
    'activities_direction_check',
    sql`${t.direction} is null or ${t.direction} in ('inbound', 'outbound')`,
  ),
  check(
    'activities_outcome_status_check',
    sql`(${t.kind} <> 'appointment' or ${t.status} <> 'done' or ${t.outcome} is not null) and (${t.status} = 'done' or ${t.outcome} is null)`,
  ),
  check('activities_ends_at_check', sql`${t.endsAt} is null or ${t.endsAt} > ${t.startsAt}`),
  check('activities_ref_pair_check', sql`(${t.refSource} is null) = (${t.refId} is null)`),
  unique('activities_account_ref_key').on(t.accountId, t.refSource, t.refId),
  index('activities_account_starts_at_idx').on(t.accountId, t.startsAt, t.id),
]);

// Per-account daily token totals, kept for future per-account limits. The day is UTC.
export const tokenUsage = pgTable('token_usage', {
  accountId: uuid('account_id').notNull().references(() => accounts.id),
  day: date('day').notNull(),
  inputTokens: bigint('input_tokens', { mode: 'number' }).notNull(),
  outputTokens: bigint('output_tokens', { mode: 'number' }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  tenantIsolation(),
  primaryKey({ columns: [t.accountId, t.day] }),
]);

/**
 * One encrypted credential per (account, provider, label). A secret can back several
 * model slots; only metadata and last4 are ever readable outside the account scope.
 */
export const accountSecrets = pgTable('account_secrets', {
  id: uuid('id').primaryKey(),
  accountId: uuid('account_id').notNull().references(() => accounts.id),
  provider: text('provider').notNull(),
  label: text('label').notNull(),
  keyCiphertext: text('key_ciphertext').notNull(),
  last4: text('last4').notNull(),
  version: integer('version').notNull(),
  metadata: jsonb('metadata').$type<SecretMetadata>().notNull().default({}),
  createdBy: text('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  rotatedAt: timestamp('rotated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  tenantIsolation(),
  unique('account_secrets_account_provider_label_key').on(t.accountId, t.provider, t.label),
  check('account_secrets_provider_check', sql`${t.provider} in ('openai', 'anthropic', 'openai_compatible')`),
  check('account_secrets_last4_check', sql`length(${t.last4}) = 4`),
  check('account_secrets_version_check', sql`${t.version} > 0`),
]);

/** A named app purpose bound to one model id and one account secret. */
export const modelSlots = pgTable('model_slots', {
  accountId: uuid('account_id').notNull().references(() => accounts.id),
  slot: text('slot').notNull(),
  secretId: uuid('secret_id').notNull().references(() => accountSecrets.id),
  modelId: text('model_id').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  tenantIsolation(),
  primaryKey({ columns: [t.accountId, t.slot] }),
  check('model_slots_slot_check', sql`${t.slot} in ('chat', 'images', 'audio', 'transcripts')`),
  check('model_slots_model_id_check', sql`length(${t.modelId}) between 1 and 200`),
]);

export const leadContacts = pgTable(
  'lead_contacts',
  {
    id: uuid('id').primaryKey(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    leadId: uuid('lead_id')
      .notNull()
      .references(() => leads.id),
    kind: text('kind').notNull(),
    value: text('value').notNull(),
    label: text('label'),
    isPrimary: boolean('is_primary').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
  tenantIsolation(),
    check('lead_contacts_kind_check', sql`${t.kind} in ('phone', 'email')`),
    unique('lead_contacts_account_kind_value_key').on(t.accountId, t.kind, t.value),
    index('lead_contacts_value_trgm_idx').using('gin', sql`${t.value} gin_trgm_ops`),
  ],
);

export const leadInquiries = pgTable(
  'lead_inquiries',
  {
    id: uuid('id').primaryKey(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    leadId: uuid('lead_id')
      .notNull()
      .references(() => leads.id),
    source: text('source').notNull(),
    refSource: text('ref_source'),
    refId: text('ref_id'),
    inboundRecordId: uuid('inbound_record_id'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    conflictLeadIds: uuid('conflict_lead_ids').array().notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [tenantIsolation(), index('lead_inquiries_lead_id_created_at_idx').on(t.leadId, t.createdAt)],
);

export const leadExternalRefs = pgTable(
  'lead_external_refs',
  {
    id: uuid('id').primaryKey(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    leadId: uuid('lead_id')
      .notNull()
      .references(() => leads.id),
    source: text('source').notNull(),
    externalId: text('external_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation(),
    unique('lead_external_refs_account_source_external_key').on(
      t.accountId, t.source, t.externalId,
    ),
    index('lead_external_refs_lead_id_idx').on(t.leadId),
  ],
);

/**
 * A property linked to a lead because the lead showed interest in it or because it
 * was offered to them. Both times can be set; visits stay in activities.
 */
export const leadInterests = pgTable('lead_interests', {
  accountId: uuid('account_id').notNull().references(() => accounts.id),
  leadId: uuid('lead_id').notNull().references(() => leads.id),
  propertyId: uuid('property_id').notNull().references(() => properties.id),
  interestedAt: timestamp('interested_at', { withTimezone: true }),
  offeredAt: timestamp('offered_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  tenantIsolation(),
  primaryKey({ columns: [t.accountId, t.leadId, t.propertyId] }),
  check('lead_interests_time_check', sql`${t.interestedAt} is not null or ${t.offeredAt} is not null`),
  index('lead_interests_account_lead_newest_idx').on(
    t.accountId,
    t.leadId,
    sql`greatest(coalesce(${t.interestedAt}, '-infinity'::timestamptz), coalesce(${t.offeredAt}, '-infinity'::timestamptz)) desc`,
  ),
]);

/**
 * One host-reported lead action (home view, search, email signal, closed deal).
 * Stored context only: visits, calls and messages keep their own tables.
 */
export const leadLog = pgTable('lead_log', {
  id: uuid('id').primaryKey(),
  accountId: uuid('account_id').notNull().references(() => accounts.id),
  leadId: uuid('lead_id').notNull().references(() => leads.id),
  category: text('category').$type<LeadLogCategory>().notNull(),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
  propertyIds: uuid('property_ids').array().notNull().default([]),
  summary: text('summary'),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  refSource: text('ref_source'),
  refId: text('ref_id'),
  createdBy: jsonb('created_by').$type<Actor>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  tenantIsolation(),
  check(
    'lead_log_category_check',
    sql`${t.category} in ('home_viewed', 'search', 'email_sent', 'email_clicked', 'email_opened', 'deal_won', 'deal_lost')`,
  ),
  check('lead_log_summary_check', sql`${t.summary} is null or char_length(${t.summary}) <= 300`),
  check('lead_log_ref_pair_check', sql`(${t.refSource} is null) = (${t.refId} is null)`),
  unique('lead_log_account_ref_key').on(t.accountId, t.refSource, t.refId),
  index('lead_log_account_lead_occurred_idx').on(
    t.accountId,
    t.leadId,
    sql`${t.occurredAt} desc`,
    sql`${t.id} desc`,
  ),
]);

/**
 * An open question: the assistant told the lead a person will confirm a fact it does not
 * have. `lead.question_save` writes it; `lead.question_answer` sets the answer and time.
 */
export const leadQuestions = pgTable('lead_questions', {
  id: uuid('id').primaryKey(),
  accountId: uuid('account_id').notNull().references(() => accounts.id),
  leadId: uuid('lead_id').notNull().references(() => leads.id),
  conversationId: uuid('conversation_id').notNull().references(() => conversations.id),
  messageId: uuid('message_id').notNull().references(() => messages.id),
  propertyId: uuid('property_id').references(() => properties.id),
  missing: text('missing').notNull(),
  answer: text('answer'),
  answeredAt: timestamp('answered_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  tenantIsolation(),
  check('lead_questions_missing_check', sql`char_length(${t.missing}) between 1 and 500`),
  check('lead_questions_answer_check', sql`(${t.answer} is null) = (${t.answeredAt} is null)`),
  index('lead_questions_account_lead_created_idx').on(
    t.accountId,
    t.leadId,
    sql`${t.createdAt} desc`,
  ),
]);

export const connections = pgTable(
  'connections',
  {
    id: uuid('id').primaryKey(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    source: text('source').notNull(),
    name: text('name').notNull(),
    secretHash: text('secret_hash'),
    credentials: text('credentials'),
    externalRef: text('external_ref'),
    status: text('status').notNull().default('active'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      'connections_source_check',
      sql`${t.source} in ('csv', 'api', 'whatsapp', 'sms', 'email')`,
    ),
    check('connections_status_check', sql`${t.status} in ('active', 'disabled')`),
    unique('connections_source_external_ref_key').on(t.source, t.externalRef),
  ],
);

export const conversations = pgTable(
  'conversations',
  {
    id: uuid('id').primaryKey(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    leadId: uuid('lead_id')
      .notNull()
      .references(() => leads.id),
    channel: text('channel').notNull(),
    /** Host app that carries the session; null for Temari's own chat. */
    service: text('service'),
    // Transport-side address. The owned channel has none: one session per lead.
    leadAddress: text('lead_address'),
    // The pinned assistant config version; null runs built-in defaults.
    assistantConfigId: uuid('assistant_config_id').references(() => assistantConfigs.id),
    // Cutover mark: the model reads only messages after it (overwrite/repin).
    contextFrom: timestamp('context_from', { withTimezone: true }),
    meta: jsonb('meta').$type<ConversationMeta>().notNull().default({}),
    tags: text('tags').array().$type<ConversationTag[]>().notNull().default([]),
    lastInboundAt: timestamp('last_inbound_at', { withTimezone: true }),
    optOutRequestedAt: timestamp('opt_out_requested_at', { withTimezone: true }),
    // Host-reported typing/recording signal; the session holds a ready reply until it expires.
    typingUntil: timestamp('typing_until', { withTimezone: true }),
    listening: boolean('listening').notNull().default(false),
    handoffNote: text('handoff_note'),
    handoffNoteAt: timestamp('handoff_note_at', { withTimezone: true }),
    // Last time an inbound of this session was edited; the reply guard compares it.
    leadEditedAt: timestamp('lead_edited_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
  tenantIsolation(),
    check(
      'conversations_channel_check',
      sql`${t.channel} in ('chat', 'email', 'voice')`,
    ),
    check(
      'conversations_tags_check',
      sql`${t.tags} <@ array['complaint','legal','broker','seller']::text[]`,
    ),
    check(
      'conversations_handoff_note_check',
      sql`(${t.handoffNote} is null) = (${t.handoffNoteAt} is null)`,
    ),
    check(
      'conversations_handoff_note_length_check',
      sql`${t.handoffNote} is null or char_length(${t.handoffNote}) between 1 and 1000`,
    ),
    // One session per lead: the whole conversation lives in one thread.
    unique('conversations_account_lead_key').on(t.accountId, t.leadId),
    index('conversations_account_lead_idx').on(t.accountId, t.leadId),
  ],
);

/**
 * In-session memory: short fact fragments appended after a turn and fed back to the
 * assistant. Transport and turn order stay out of it; one session holds one lead.
 */
export const conversationMemories = pgTable('conversation_memories', {
  id: uuid('id').primaryKey(),
  accountId: uuid('account_id')
    .notNull()
    .references(() => accounts.id),
  conversationId: uuid('conversation_id')
    .notNull()
    .references(() => conversations.id),
  text: text('text').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  tenantIsolation(),
  check('conversation_memories_text_check', sql`length(${t.text}) between 1 and 500`),
  index('conversation_memories_account_conversation_idx').on(t.accountId, t.conversationId),
]);

export const messages = pgTable(
  'messages',
  {
    id: uuid('id').primaryKey(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id),
    direction: text('direction').notNull(),
    /** Authoritative channel of this message; the conversation keeps the first seen. */
    channel: text('channel').notNull().default('chat'),
    /** Host app that carried it; null for Temari's own chat. */
    service: text('service'),
    body: text('body').notNull(),
    /** Links to host-owned media; Temari stores them and never fetches them. */
    attachments: jsonb('attachments').$type<MediaLink[]>().notNull().default([]),
    /** Recorded outside this API with message.log: assistant context only. */
    logged: boolean('logged').notNull().default(false),
    /** Why our code sent it; null for a human send, inbound or logged message. */
    category: text('category').$type<MessageCategory>(),
    templateKey: text('template_key'),
    meta: jsonb('meta').$type<MessageMeta>().notNull().default({}),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    /** The texts this message had before each edit, oldest first; `body` is the newest. */
    versions: jsonb('versions').$type<MessageVersion[]>().notNull().default([]),
    /** The lead's reaction on this message; null until one arrives. */
    reaction: jsonb('reaction').$type<MessageReaction | null>(),
    /** Set once by message.delete: the text stays stored, readers show it as deleted. */
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    refSource: text('ref_source'),
    refId: text('ref_id'),
    status: text('status').notNull(),
    error: text('error'),
    sentBy: jsonb('sent_by').$type<Actor>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
  tenantIsolation(),
    check('messages_direction_check', sql`${t.direction} in ('inbound', 'outbound')`),
    check(
      'messages_channel_check',
      sql`${t.channel} in ('chat', 'email', 'voice')`,
    ),
    check(
      'messages_status_check',
      sql`${t.status} in ('queued', 'sent', 'delivered', 'read', 'failed', 'received')`,
    ),
    check(
      'messages_category_check',
      sql`${t.category} is null or ${t.category} in ('first_contact', 'reply', 'follow_up', 'visit_reminder', 'rebook', 'handoff', 'email')`,
    ),
    check('messages_ref_pair_check', sql`(${t.refSource} is null) = (${t.refId} is null)`),
    unique('messages_account_ref_key').on(t.accountId, t.refSource, t.refId),
    index('messages_conversation_created_idx').on(t.conversationId, t.createdAt),
    // Thread search: substring match on the body, the pattern the lead search uses.
    index('messages_body_trgm_idx').using('gin', sql`${t.body} gin_trgm_ops`),
  ],
);

/** One uploaded CSV: the extract phase's file handle and its load progress. */
export const csvFiles = pgTable('csv_files', {
  id: uuid('id').primaryKey(),
  accountId: uuid('account_id')
    .notNull()
    .references(() => accounts.id),
  name: text('name').notNull(),
  category: text('category').notNull(),
  /** sha256 of the trimmed, sorted header names: binds one mapping template. */
  columnsHash: text('columns_hash').notNull(),
  rowCount: integer('row_count').notNull(),
  /** Rows the upload skipped as duplicates of records already on the connection. */
  duplicateCount: integer('duplicate_count').notNull().default(0),
  status: text('status').notNull().default('pending_mapping'),
  /** What a load does when a row's contact already belongs to a lead. */
  duplicateStrategy: text('duplicate_strategy').notNull().default('append'),
  /** The mapping this file was tested with; `csv_file.start` loads exactly this one. */
  mapping: jsonb('mapping').$type<CsvMapping>(),
  /** Gate before any load: untested until `csv_file.test` (or an auto-load) ran. */
  testState: text('test_state').notNull().default('untested'),
  testSummary: jsonb('test_summary').$type<CsvFileTestSummary>(),
  testRunAt: timestamp('test_run_at', { withTimezone: true }),
  loadedCount: integer('loaded_count').notNull().default(0),
  failedCount: integer('failed_count').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  tenantIsolation(),
  check('csv_files_category_check', sql`${t.category} in ('lead', 'property')`),
  check(
    'csv_files_status_check',
    sql`${t.status} in ('pending_mapping', 'loading', 'loaded', 'partial', 'failed')`,
  ),
  check('csv_files_test_state_check', sql`${t.testState} in ('untested', 'passed', 'failed')`),
  check(
    'csv_files_duplicate_strategy_check',
    sql`${t.duplicateStrategy} in ('append', 'fill_blanks', 'overwrite')`,
  ),
  index('csv_files_account_updated_id_idx').on(t.accountId, t.updatedAt, t.id),
]);

export const inboundRecords = pgTable(
  'inbound_records',
  {
    id: uuid('id').primaryKey(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    connectionId: uuid('connection_id')
      .notNull()
      .references(() => connections.id),
    source: text('source').notNull(),
    /** Set on CSV file rows only; other sources leave it null. */
    csvFileId: uuid('csv_file_id').references(() => csvFiles.id),
    loadState: text('load_state'),
    loadErrors: jsonb('load_errors').$type<string[]>(),
    dedupKey: text('dedup_key').notNull(),
    payload: jsonb('payload').notNull(),
    status: text('status').notNull().default('received'),
    transformed: jsonb('transformed'),
    reason: text('reason'),
    blockedPhase: text('blocked_phase'),
    leadId: uuid('lead_id').references(() => leads.id),
    attempts: integer('attempts').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
  tenantIsolation(),
    check(
      'inbound_records_source_check',
      sql`${t.source} in ('csv', 'api', 'whatsapp', 'sms', 'email')`,
    ),
    // shortcut: mapped stays in the CHECK for one deploy; drop it in the next migration once no running build writes it.
    check('inbound_records_status_check', sql`${t.status} in ('received', 'mapped', 'transformed', 'loaded', 'blocked')`),
    check('inbound_records_blocked_phase_check', sql`${t.blockedPhase} in ('transform', 'load')`),
    check('inbound_records_load_state_check', sql`${t.loadState} in ('pending', 'loaded', 'failed')`),
    unique('inbound_records_connection_dedup_key_key').on(t.connectionId, t.dedupKey),
    index('inbound_records_csv_file_id_idx').on(t.csvFileId, t.id),
  ],
);

/** A saved CSV mapping per account: the origin-to-target field plan for one import target. */
export const csvMappings = pgTable('csv_mappings', {
  id: uuid('id').primaryKey(),
  accountId: uuid('account_id')
    .notNull()
    .references(() => accounts.id),
  target: text('target').notNull(),
  name: text('name').notNull(),
  mapping: jsonb('mapping').$type<CsvMapping>().notNull(),
  /** The header set this template was approved for; null on hand-saved mappings. */
  columnsHash: text('columns_hash'),
  /** Set once a load run finished with at least one loaded row; enables auto-load. */
  proven: boolean('proven').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  tenantIsolation(),
  check('csv_mappings_target_check', sql`${t.target} in ('lead', 'property')`),
  unique('csv_mappings_account_target_name_key').on(t.accountId, t.target, t.name),
  // Nullable: several hand-saved mappings may exist without a hash, one per hash at most.
  unique('csv_mappings_account_target_columns_hash_key')
    .on(t.accountId, t.target, t.columnsHash),
]);

// shortcut: no retention purge and no operator UI, add both before onboarding external accounts.
// Platform-level: no account_id and no tenant RLS — the account is unknown until the body parses.
export const inboundQuarantine = pgTable(
  'inbound_quarantine',
  {
    id: uuid('id').primaryKey(),
    source: text('source').notNull(),
    connectionHint: text('connection_hint'),
    bodyHash: text('body_hash').notNull(),
    bodyCiphertext: text('body_ciphertext').notNull(),
    attempts: integer('attempts').notNull().default(1),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    reason: text('reason').notNull(),
  },
  (t) => [
    unique('inbound_quarantine_source_body_hash_key').on(t.source, t.bodyHash),
    check('inbound_quarantine_reason_check', sql`length(${t.reason}) <= 200`),
  ],
);

export const properties = pgTable(
  'properties',
  {
    id: uuid('id').primaryKey(),
    accountId: uuid('account_id').notNull().references(() => accounts.id),
    parentId: uuid('parent_id').references((): AnyPgColumn => properties.id),
    projectId: uuid('project_id').references(() => projects.id),
    kind: text('kind').notNull(),
    use: text('use'),
    subtype: text('subtype'),
    name: text('name').notNull(),
    description: text('description'),
    media: jsonb('media').$type<MediaLink[]>().notNull().default([]),
    tags: text('tags').array().notNull().default([]),
    active: boolean('active').notNull().default(false),
    latitude: doublePrecision('latitude'),
    longitude: doublePrecision('longitude'),
    state: text('state'),
    city: text('city'),
    neighborhood: text('neighborhood'),
    address: text('address'),
    addressIsPrivate: boolean('address_is_private').notNull().default(true),
    deliveryStage: text('delivery_stage'),
    deliveryDate: date('delivery_date'),
    deliveryDatePrecision: text('delivery_date_precision'),
    deliveryFinish: text('delivery_finish'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    refSource: text('ref_source'),
    refId: text('ref_id'),
    detailObservedAt: timestamp('detail_observed_at', { withTimezone: true }),
    lifecycleObservedAt: timestamp('lifecycle_observed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
  tenantIsolation(),
    check(
      'properties_kind_check',
      sql`${t.kind} in ('terrain', 'house', 'building', 'unit', 'development')`,
    ),
    check(
      'properties_use_check',
      sql`${t.use} is null or ${t.use} in ('residential', 'commercial', 'industrial', 'mixed', 'agricultural', 'tourist')`,
    ),
    check(
      'properties_coordinates_check',
      sql`(${t.latitude} is null) = (${t.longitude} is null)`,
    ),
    check(
      'properties_delivery_stage_check',
      sql`${t.deliveryStage} is null or ${t.deliveryStage} in ('ready', 'under_construction', 'presale')`,
    ),
    check(
      'properties_delivery_date_precision_check',
      sql`${t.deliveryDatePrecision} is null or ${t.deliveryDatePrecision} in ('day', 'month', 'quarter', 'year')`,
    ),
    check(
      'properties_delivery_date_precision_needs_date_check',
      sql`${t.deliveryDatePrecision} is null or ${t.deliveryDate} is not null`,
    ),
    check(
      'properties_delivery_finish_check',
      sql`${t.deliveryFinish} is null or ${t.deliveryFinish} in ('shell', 'grey_shell', 'white_shell', 'finished')`,
    ),
    check(
      'properties_delivery_group_check',
      sql`${t.deliveryStage} is not null or (${t.deliveryDate} is null and ${t.deliveryDatePrecision} is null and ${t.deliveryFinish} is null)`,
    ),
    check(
      'properties_project_member_check',
      sql`${t.projectId} is null or (${t.parentId} is null and ${t.kind} <> 'unit')`,
    ),
    check(
      'properties_media_check',
      sql`jsonb_typeof(${t.media}) = 'array' and jsonb_array_length(${t.media}) <= 50`,
    ),
    check('properties_ref_pair_check', sql`(${t.refSource} is null) = (${t.refId} is null)`),
    unique('properties_account_ref_key').on(t.accountId, t.refSource, t.refId),
    index('properties_account_active_idx').on(t.accountId, t.active),
    index('properties_tags_gin_idx').using('gin', t.tags),
    index('properties_parent_id_idx').on(t.parentId),
    index('properties_project_id_idx').on(t.projectId),
  ],
);

/** One recorded change of a price, availability or delivery field; read back into the lead card on the next reply. */
export const propertyChanges = pgTable('property_changes', {
  id: uuid('id').primaryKey(),
  accountId: uuid('account_id').notNull().references(() => accounts.id),
  propertyId: uuid('property_id').notNull().references(() => properties.id),
  field: text('field').notNull(),
  operation: text('operation'),
  rentalPeriod: text('rental_period'),
  oldValue: jsonb('old_value'),
  newValue: jsonb('new_value'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  tenantIsolation(),
  check('property_changes_field_check', sql`${t.field} in ('price', 'active', 'delivery')`),
  check('property_changes_operation_check', sql`${t.operation} is null or ${t.operation} in ('sale', 'rental')`),
  check(
    'property_changes_rental_period_check',
    sql`${t.rentalPeriod} is null or ${t.rentalPeriod} in ('month', 'week', 'night')`,
  ),
  index('property_changes_account_property_created_idx').on(
    t.accountId,
    t.propertyId,
    sql`${t.createdAt} desc`,
  ),
]);

export const propertyOperations = pgTable(
  'property_operations',
  {
    id: uuid('id').primaryKey(),
    accountId: uuid('account_id').notNull().references(() => accounts.id),
    propertyId: uuid('property_id').notNull().references(() => properties.id),
    type: text('type').notNull(),
    price: numeric('price', { precision: 14, scale: 2 }),
    priceOnRequest: boolean('price_on_request').notNull().default(false),
    currency: text('currency').notNull(),
    priceBasis: text('price_basis').notNull().default('total'),
    rentalPeriod: text('rental_period'),
    includes: text('includes').array().notNull().default([]),
    financing: text('financing').array().notNull().default([]),
    terms: text('terms'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
  tenantIsolation(),
    check('property_operations_type_check', sql`${t.type} in ('sale', 'rental')`),
    // a null price passes the >= 0 check; the pair check keeps price and the flag exclusive
    check('property_operations_price_check', sql`${t.price} >= 0`),
    check(
      'property_operations_price_on_request_check',
      sql`${t.priceOnRequest} = (${t.price} is null)`,
    ),
    check('property_operations_currency_check', sql`length(${t.currency}) = 3`),
    check(
      'property_operations_price_basis_check',
      sql`${t.priceBasis} in ('total', 'per_m2')`,
    ),
    check(
      'property_operations_rental_period_check',
      sql`${t.rentalPeriod} is null or ${t.rentalPeriod} in ('month', 'week', 'night')`,
    ),
    check(
      'property_operations_rental_period_type_check',
      sql`(${t.type} = 'rental') = (${t.rentalPeriod} is not null)`,
    ),
    unique('property_operations_property_type_period_key')
      .on(t.propertyId, t.type, t.rentalPeriod)
      .nullsNotDistinct(),
  ],
);

export const propertySpecs = pgTable(
  'property_specs',
  {
    id: uuid('id').primaryKey(),
    accountId: uuid('account_id').notNull().references(() => accounts.id),
    propertyId: uuid('property_id').notNull().references(() => properties.id),
    scope: text('scope').notNull(),
    key: text('key').notNull(),
    valueText: text('value_text'),
    valueNumber: numeric('value_number', { precision: 14, scale: 4 }),
    valueBoolean: boolean('value_boolean'),
    unit: text('unit'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
  tenantIsolation(),
    check('property_specs_scope_check', sql`${t.scope} in ('unit', 'group')`),
    check(
      'property_specs_value_check',
      sql`(${t.valueText} is not null)::int + (${t.valueNumber} is not null)::int + (${t.valueBoolean} is not null)::int = 1`,
    ),
    unique('property_specs_property_scope_key_key').on(t.propertyId, t.scope, t.key),
  ],
);

export const propertyCharges = pgTable(
  'property_charges',
  {
    id: uuid('id').primaryKey(),
    accountId: uuid('account_id').notNull().references(() => accounts.id),
    propertyId: uuid('property_id').notNull().references(() => properties.id),
    kind: text('kind').notNull(),
    amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
    currency: text('currency').notNull(),
    period: text('period').notNull(),
    operationType: text('operation_type'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
  tenantIsolation(),
    check('property_charges_kind_check', sql`${t.kind} in ('maintenance_fee', 'property_tax', 'deposit', 'agency_fee')`),
    check('property_charges_period_check', sql`${t.period} in ('once', 'month', 'quarter', 'year')`),
    check('property_charges_operation_type_check', sql`${t.operationType} is null or ${t.operationType} in ('sale', 'rental')`),
    check('property_charges_amount_check', sql`${t.amount} >= 0`),
    check('property_charges_currency_check', sql`length(${t.currency}) = 3`),
    unique('property_charges_property_kind_operation_key')
      .on(t.propertyId, t.kind, t.operationType)
      .nullsNotDistinct(),
  ],
);

/** Registered host MCP servers: optional encrypted bearer key, optional tool allowlist. */
export const mcpServers = pgTable('mcp_servers', {
  id: uuid('id').primaryKey(),
  accountId: uuid('account_id')
    .notNull()
    .references(() => accounts.id),
  name: text('name').notNull(),
  url: text('url').notNull(),
  keyCiphertext: text('key_ciphertext'),
  keyLast4: text('key_last4'),
  tools: text('tools').array(),
  status: text('status').notNull().default('active'),
  createdBy: text('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  tenantIsolation(),
  check('mcp_servers_status_check', sql`${t.status} in ('active', 'inactive')`),
  unique('mcp_servers_account_name_key').on(t.accountId, t.name),
]);

export const webhookSubscriptions = pgTable(
  'webhook_subscriptions',
  {
    id: uuid('id').primaryKey(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    url: text('url').notNull(),
    eventTypes: text('event_types').array().notNull(),
    secretCiphertext: text('secret_ciphertext').notNull(),
    status: text('status').notNull().default('active'),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
  tenantIsolation(),
    check('webhook_subscriptions_status_check', sql`${t.status} in ('active', 'disabled')`),
    index('webhook_subscriptions_account_id_idx').on(t.accountId).where(sql`${t.deletedAt} is null`),
  ],
);

export const outbox = pgTable('outbox', {
  id: uuid('id').primaryKey(),
  accountId: uuid('account_id').references(() => accounts.id, { onDelete: 'restrict' }),
  type: text('type').notNull(),
  subject: text('subject').notNull(),
  envelope: jsonb('envelope').$type<EventEnvelope>().notNull(),
  status: text('status').notNull().default('queued'),
  attempts: integer('attempts').notNull().default(0),
  availableAt: timestamp('available_at', { withTimezone: true }).notNull().defaultNow(),
  lockedAt: timestamp('locked_at', { withTimezone: true }),
  lastError: text('last_error'),
  lane: text('lane'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  processedAt: timestamp('processed_at', { withTimezone: true }),
}, (t) => [
  check('outbox_status_check', sql`${t.status} in ('queued', 'processing', 'done', 'failed')`),
  index('outbox_status_available_at_idx').on(t.status, t.availableAt),
  index('outbox_lane_idx').on(t.accountId, t.lane).where(sql`${t.lane} is not null`),
]);

/** Circuit breaker per outbox lane. Written by the claim path, which has no tenant scope, so no RLS. */
export const outboxLanes = pgTable('outbox_lanes', {
  accountId: uuid('account_id').notNull().references(() => accounts.id, { onDelete: 'restrict' }),
  lane: text('lane').notNull(),
  state: text('state').notNull().default('closed'),
  consecutiveFailures: integer('consecutive_failures').notNull().default(0),
  openedAt: timestamp('opened_at', { withTimezone: true }),
  probeAt: timestamp('probe_at', { withTimezone: true }),
  cooldownSeconds: integer('cooldown_seconds').notNull().default(900),
  lastError: text('last_error'),
  probeOutboxId: uuid('probe_outbox_id'),
  probeLockedAt: timestamp('probe_locked_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.accountId, t.lane] }),
  check('outbox_lanes_state_check', sql`${t.state} in ('closed', 'open', 'half_open')`),
]);
