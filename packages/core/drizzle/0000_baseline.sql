CREATE TABLE "account_secrets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"label" text NOT NULL,
	"key_ciphertext" text NOT NULL,
	"last4" text NOT NULL,
	"version" integer NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"rotated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_secrets_account_provider_label_key" UNIQUE("account_id","provider","label"),
	CONSTRAINT "account_secrets_provider_check" CHECK ("account_secrets"."provider" in ('openai', 'anthropic', 'openai_compatible')),
	CONSTRAINT "account_secrets_last4_check" CHECK (length("account_secrets"."last4") = 4),
	CONSTRAINT "account_secrets_version_check" CHECK ("account_secrets"."version" > 0)
);
--> statement-breakpoint
ALTER TABLE "account_secrets" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "account_vocabulary" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"key" text NOT NULL,
	"label" text NOT NULL,
	"plural" text,
	"aliases" text[] DEFAULT '{}' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_vocabulary_account_locale_key_key" UNIQUE("account_id","locale","key"),
	CONSTRAINT "account_vocabulary_locale_check" CHECK ("account_vocabulary"."locale" in ('en', 'en-GB', 'es-MX', 'es-ES'))
);
--> statement-breakpoint
ALTER TABLE "account_vocabulary" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "accounts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"country" text NOT NULL,
	"timezone" text NOT NULL,
	"first_contact" text DEFAULT 'off' NOT NULL,
	"human_reply" text DEFAULT 'stop_assistant' NOT NULL,
	"lead_ref_policy" text DEFAULT 'first' NOT NULL,
	"visit_capacity" integer DEFAULT 1 NOT NULL,
	"assistant_rr_cursor" integer DEFAULT 0 NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"ref_source" text,
	"ref_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "accounts_email_unique" UNIQUE("email"),
	CONSTRAINT "accounts_ref_key" UNIQUE("ref_source","ref_id"),
	CONSTRAINT "accounts_country_check" CHECK ("accounts"."country" in ('MX', 'ES')),
	CONSTRAINT "accounts_first_contact_check" CHECK ("accounts"."first_contact" in ('auto', 'off')),
	CONSTRAINT "accounts_human_reply_check" CHECK ("accounts"."human_reply" in ('stop_assistant', 'require_stop')),
	CONSTRAINT "accounts_lead_ref_policy_check" CHECK ("accounts"."lead_ref_policy" in ('first', 'latest')),
	CONSTRAINT "accounts_visit_capacity_check" CHECK ("accounts"."visit_capacity" between 1 and 50),
	CONSTRAINT "accounts_ref_pair_check" CHECK (("accounts"."ref_source" is null) = ("accounts"."ref_id" is null))
);
--> statement-breakpoint
CREATE TABLE "activities" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"lead_id" uuid,
	"property_id" uuid,
	"kind" text NOT NULL,
	"mode" text DEFAULT 'in_person' NOT NULL,
	"meeting_url" text,
	"calendar_id" uuid,
	"status" text NOT NULL,
	"outcome" text,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone,
	"note" text,
	"performed_by" text,
	"direction" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"ref_source" text,
	"ref_id" text,
	"created_by" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "activities_account_ref_key" UNIQUE("account_id","ref_source","ref_id"),
	CONSTRAINT "activities_kind_check" CHECK ("activities"."kind" in ('call', 'appointment', 'notification')),
	CONSTRAINT "activities_lead_kind_check" CHECK ("activities"."kind" = 'appointment' or "activities"."lead_id" is not null),
	CONSTRAINT "activities_property_kind_check" CHECK ("activities"."kind" = 'appointment' or "activities"."property_id" is null),
	CONSTRAINT "activities_mode_check" CHECK ("activities"."mode" in ('in_person', 'online')),
	CONSTRAINT "activities_mode_kind_check" CHECK ("activities"."mode" = 'in_person' or "activities"."kind" = 'appointment'),
	CONSTRAINT "activities_status_check" CHECK ("activities"."status" in ('scheduled', 'done', 'cancelled')),
	CONSTRAINT "activities_outcome_check" CHECK ("activities"."outcome" is null or "activities"."outcome" in ('held', 'no_show')),
	CONSTRAINT "activities_direction_check" CHECK ("activities"."direction" is null or "activities"."direction" in ('inbound', 'outbound')),
	CONSTRAINT "activities_outcome_status_check" CHECK (("activities"."kind" <> 'appointment' or "activities"."status" <> 'done' or "activities"."outcome" is not null) and ("activities"."status" = 'done' or "activities"."outcome" is null)),
	CONSTRAINT "activities_ends_at_check" CHECK ("activities"."ends_at" is null or "activities"."ends_at" > "activities"."starts_at"),
	CONSTRAINT "activities_ref_pair_check" CHECK (("activities"."ref_source" is null) = ("activities"."ref_id" is null))
);
--> statement-breakpoint
ALTER TABLE "activities" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "agent_availability" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"calendar_id" uuid,
	"weekday" smallint NOT NULL,
	"start_minute" integer NOT NULL,
	"end_minute" integer NOT NULL,
	"timezone" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_availability_account_calendar_weekday_start_key" UNIQUE NULLS NOT DISTINCT("account_id","calendar_id","weekday","start_minute"),
	CONSTRAINT "agent_availability_weekday_check" CHECK ("agent_availability"."weekday" between 0 and 6),
	CONSTRAINT "agent_availability_start_minute_check" CHECK ("agent_availability"."start_minute" between 0 and 1440),
	CONSTRAINT "agent_availability_end_minute_check" CHECK ("agent_availability"."end_minute" between 0 and 1440),
	CONSTRAINT "agent_availability_range_check" CHECK ("agent_availability"."start_minute" < "agent_availability"."end_minute")
);
--> statement-breakpoint
ALTER TABLE "agent_availability" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "api_keys" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"name" text NOT NULL,
	"prefix" text NOT NULL,
	"key_hash" text NOT NULL,
	"scopes" text[] NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "api_keys_key_hash_unique" UNIQUE("key_hash")
);
--> statement-breakpoint
CREATE TABLE "assistant_configs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"playbook" text DEFAULT 'default' NOT NULL,
	"goal" text NOT NULL,
	"tone" text,
	"required_fields" text[] NOT NULL,
	"handoff_on" text[] NOT NULL,
	"pace" text NOT NULL,
	"scheduling" text NOT NULL,
	"offers" text NOT NULL,
	"follow_up" text DEFAULT 'standard' NOT NULL,
	"handoff_message_mode" text DEFAULT 'off' NOT NULL,
	"handoff_message" text,
	"opener" text DEFAULT 'assistant' NOT NULL,
	"offer_scope" text DEFAULT 'inventory' NOT NULL,
	"after_handoff" text DEFAULT 'listen' NOT NULL,
	"agent_name" text,
	"presentation" text,
	"follow_up_custom" jsonb,
	"pace_custom" jsonb,
	"notice_minutes" integer,
	"quiet_hours" jsonb,
	"language" text,
	"timezone" text,
	"country" text,
	"calendar" text,
	"meeting_modes" text[] DEFAULT '{"in_person"}' NOT NULL,
	"inventory_tags" text[] DEFAULT '{}' NOT NULL,
	"host_servers" text[],
	"is_active" boolean DEFAULT false NOT NULL,
	"created_by" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assistant_configs_account_version_key" UNIQUE("account_id","version"),
	CONSTRAINT "assistant_configs_goal_check" CHECK ("assistant_configs"."goal" in ('book_visit', 'qualify_only', 'qualify_then_handoff')),
	CONSTRAINT "assistant_configs_tone_check" CHECK ("assistant_configs"."tone" is null or "assistant_configs"."tone" in ('warm', 'neutral', 'formal')),
	CONSTRAINT "assistant_configs_required_fields_check" CHECK ("assistant_configs"."required_fields" <@ array['budget','zone','timing','property_type','operation']::text[]),
	CONSTRAINT "assistant_configs_handoff_on_check" CHECK ("assistant_configs"."handoff_on" <@ array['price_negotiation','financing','complaint','legal']::text[]),
	CONSTRAINT "assistant_configs_pace_check" CHECK ("assistant_configs"."pace" in ('compact', 'standard', 'extended')),
	CONSTRAINT "assistant_configs_scheduling_check" CHECK ("assistant_configs"."scheduling" in ('same_day', 'next_day', 'planned')),
	CONSTRAINT "assistant_configs_offers_check" CHECK ("assistant_configs"."offers" in ('one', 'three', 'five', 'full_day')),
	CONSTRAINT "assistant_configs_follow_up_check" CHECK ("assistant_configs"."follow_up" in ('off', 'gentle', 'standard')),
	CONSTRAINT "assistant_configs_handoff_message_mode_check" CHECK ("assistant_configs"."handoff_message_mode" in ('off', 'budget', 'always')),
	CONSTRAINT "assistant_configs_opener_check" CHECK ("assistant_configs"."opener" in ('assistant', 'lead')),
	CONSTRAINT "assistant_configs_offer_scope_check" CHECK ("assistant_configs"."offer_scope" in ('inventory', 'listing')),
	CONSTRAINT "assistant_configs_after_handoff_check" CHECK ("assistant_configs"."after_handoff" in ('listen', 'off')),
	CONSTRAINT "assistant_configs_handoff_message_check" CHECK ("assistant_configs"."handoff_message_mode" = 'off' or ("assistant_configs"."handoff_message" is not null and char_length("assistant_configs"."handoff_message") between 1 and 500)),
	CONSTRAINT "assistant_configs_language_check" CHECK ("assistant_configs"."language" is null or "assistant_configs"."language" in ('es', 'en')),
	CONSTRAINT "assistant_configs_country_check" CHECK ("assistant_configs"."country" is null or "assistant_configs"."country" in ('MX', 'ES')),
	CONSTRAINT "assistant_configs_calendar_check" CHECK ("assistant_configs"."calendar" is null or "assistant_configs"."calendar" ~ '^[a-z0-9_]{1,40}$'),
	CONSTRAINT "assistant_configs_meeting_modes_check" CHECK ("assistant_configs"."meeting_modes" <@ array['in_person','online']::text[] and cardinality("assistant_configs"."meeting_modes") >= 1),
	CONSTRAINT "assistant_configs_inventory_tags_check" CHECK (cardinality("assistant_configs"."inventory_tags") <= 10),
	CONSTRAINT "assistant_configs_host_servers_check" CHECK ("assistant_configs"."host_servers" is null or cardinality("assistant_configs"."host_servers") <= 10),
	CONSTRAINT "assistant_configs_version_check" CHECK ("assistant_configs"."version" >= 1),
	CONSTRAINT "assistant_configs_playbook_check" CHECK ("assistant_configs"."playbook" ~ '^[a-z0-9_]{1,40}$'),
	CONSTRAINT "assistant_configs_required_fields_nonempty_check" CHECK (cardinality("assistant_configs"."required_fields") >= 1)
);
--> statement-breakpoint
ALTER TABLE "assistant_configs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "calendars" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"name" text NOT NULL,
	"timezone" text NOT NULL,
	"visit_capacity" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "calendars_account_name_key" UNIQUE("account_id","name"),
	CONSTRAINT "calendars_name_check" CHECK ("calendars"."name" ~ '^[a-z0-9_]{1,40}$'),
	CONSTRAINT "calendars_visit_capacity_check" CHECK ("calendars"."visit_capacity" between 1 and 50)
);
--> statement-breakpoint
ALTER TABLE "calendars" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "connections" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"source" text NOT NULL,
	"name" text NOT NULL,
	"secret_hash" text,
	"credentials" text,
	"external_ref" text,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "connections_source_external_ref_key" UNIQUE("source","external_ref"),
	CONSTRAINT "connections_source_check" CHECK ("connections"."source" in ('csv', 'api', 'whatsapp', 'sms', 'email')),
	CONSTRAINT "connections_status_check" CHECK ("connections"."status" in ('active', 'disabled'))
);
--> statement-breakpoint
CREATE TABLE "conversation_memories" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversation_memories_text_check" CHECK (length("conversation_memories"."text") between 1 and 500)
);
--> statement-breakpoint
ALTER TABLE "conversation_memories" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "conversations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"lead_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"service" text,
	"lead_address" text,
	"assistant_config_id" uuid,
	"context_from" timestamp with time zone,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"tags" text[] DEFAULT '{}' NOT NULL,
	"last_inbound_at" timestamp with time zone,
	"opt_out_requested_at" timestamp with time zone,
	"typing_until" timestamp with time zone,
	"listening" boolean DEFAULT false NOT NULL,
	"handoff_note" text,
	"handoff_note_at" timestamp with time zone,
	"lead_edited_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversations_account_lead_key" UNIQUE("account_id","lead_id"),
	CONSTRAINT "conversations_channel_check" CHECK ("conversations"."channel" in ('chat', 'email', 'voice')),
	CONSTRAINT "conversations_tags_check" CHECK ("conversations"."tags" <@ array['complaint','legal','broker','seller']::text[]),
	CONSTRAINT "conversations_handoff_note_check" CHECK (("conversations"."handoff_note" is null) = ("conversations"."handoff_note_at" is null)),
	CONSTRAINT "conversations_handoff_note_length_check" CHECK ("conversations"."handoff_note" is null or char_length("conversations"."handoff_note") between 1 and 1000)
);
--> statement-breakpoint
ALTER TABLE "conversations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "csv_files" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"name" text NOT NULL,
	"category" text NOT NULL,
	"columns_hash" text NOT NULL,
	"row_count" integer NOT NULL,
	"duplicate_count" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'pending_mapping' NOT NULL,
	"duplicate_strategy" text DEFAULT 'append' NOT NULL,
	"mapping" jsonb,
	"test_state" text DEFAULT 'untested' NOT NULL,
	"test_summary" jsonb,
	"test_run_at" timestamp with time zone,
	"loaded_count" integer DEFAULT 0 NOT NULL,
	"failed_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "csv_files_category_check" CHECK ("csv_files"."category" in ('lead', 'property')),
	CONSTRAINT "csv_files_status_check" CHECK ("csv_files"."status" in ('pending_mapping', 'loading', 'loaded', 'partial', 'failed')),
	CONSTRAINT "csv_files_test_state_check" CHECK ("csv_files"."test_state" in ('untested', 'passed', 'failed')),
	CONSTRAINT "csv_files_duplicate_strategy_check" CHECK ("csv_files"."duplicate_strategy" in ('append', 'fill_blanks', 'overwrite'))
);
--> statement-breakpoint
ALTER TABLE "csv_files" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "csv_mappings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"target" text NOT NULL,
	"name" text NOT NULL,
	"mapping" jsonb NOT NULL,
	"columns_hash" text,
	"proven" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "csv_mappings_account_target_name_key" UNIQUE("account_id","target","name"),
	CONSTRAINT "csv_mappings_account_target_columns_hash_key" UNIQUE("account_id","target","columns_hash"),
	CONSTRAINT "csv_mappings_target_check" CHECK ("csv_mappings"."target" in ('lead', 'property'))
);
--> statement-breakpoint
ALTER TABLE "csv_mappings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "idempotency_keys" (
	"account_id" uuid NOT NULL,
	"key" text NOT NULL,
	"command" text NOT NULL,
	"input_hash" text NOT NULL,
	"result" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "idempotency_keys_account_id_key_pk" PRIMARY KEY("account_id","key")
);
--> statement-breakpoint
ALTER TABLE "idempotency_keys" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "inbound_quarantine" (
	"id" uuid PRIMARY KEY NOT NULL,
	"source" text NOT NULL,
	"connection_hint" text,
	"body_hash" text NOT NULL,
	"body_ciphertext" text NOT NULL,
	"attempts" integer DEFAULT 1 NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reason" text NOT NULL,
	CONSTRAINT "inbound_quarantine_source_body_hash_key" UNIQUE("source","body_hash"),
	CONSTRAINT "inbound_quarantine_reason_check" CHECK (length("inbound_quarantine"."reason") <= 200)
);
--> statement-breakpoint
CREATE TABLE "inbound_records" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"source" text NOT NULL,
	"csv_file_id" uuid,
	"load_state" text,
	"load_errors" jsonb,
	"dedup_key" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'received' NOT NULL,
	"transformed" jsonb,
	"reason" text,
	"blocked_phase" text,
	"lead_id" uuid,
	"attempts" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbound_records_connection_dedup_key_key" UNIQUE("connection_id","dedup_key"),
	CONSTRAINT "inbound_records_source_check" CHECK ("inbound_records"."source" in ('csv', 'api', 'whatsapp', 'sms', 'email')),
	CONSTRAINT "inbound_records_status_check" CHECK ("inbound_records"."status" in ('received', 'mapped', 'transformed', 'loaded', 'blocked')),
	CONSTRAINT "inbound_records_blocked_phase_check" CHECK ("inbound_records"."blocked_phase" in ('transform', 'load')),
	CONSTRAINT "inbound_records_load_state_check" CHECK ("inbound_records"."load_state" in ('pending', 'loaded', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "inbound_records" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "knowledge_notes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"topic" text DEFAULT 'general' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "knowledge_notes_topic_check" CHECK ("knowledge_notes"."topic" in ('general', 'complaint', 'legal'))
);
--> statement-breakpoint
ALTER TABLE "knowledge_notes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "lead_contacts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"lead_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"value" text NOT NULL,
	"label" text,
	"is_primary" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lead_contacts_account_kind_value_key" UNIQUE("account_id","kind","value"),
	CONSTRAINT "lead_contacts_kind_check" CHECK ("lead_contacts"."kind" in ('phone', 'email'))
);
--> statement-breakpoint
ALTER TABLE "lead_contacts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "lead_external_refs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"lead_id" uuid NOT NULL,
	"source" text NOT NULL,
	"external_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lead_external_refs_account_source_external_key" UNIQUE("account_id","source","external_id")
);
--> statement-breakpoint
ALTER TABLE "lead_external_refs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "lead_inquiries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"lead_id" uuid NOT NULL,
	"source" text NOT NULL,
	"ref_source" text,
	"ref_id" text,
	"inbound_record_id" uuid,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"conflict_lead_ids" uuid[] DEFAULT '{}' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "lead_inquiries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "lead_interests" (
	"account_id" uuid NOT NULL,
	"lead_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"interested_at" timestamp with time zone,
	"offered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lead_interests_account_id_lead_id_property_id_pk" PRIMARY KEY("account_id","lead_id","property_id"),
	CONSTRAINT "lead_interests_time_check" CHECK ("lead_interests"."interested_at" is not null or "lead_interests"."offered_at" is not null)
);
--> statement-breakpoint
ALTER TABLE "lead_interests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "lead_log" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"lead_id" uuid NOT NULL,
	"category" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"property_ids" uuid[] DEFAULT '{}' NOT NULL,
	"summary" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"ref_source" text,
	"ref_id" text,
	"created_by" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lead_log_account_ref_key" UNIQUE("account_id","ref_source","ref_id"),
	CONSTRAINT "lead_log_category_check" CHECK ("lead_log"."category" in ('home_viewed', 'search', 'email_sent', 'email_clicked', 'email_opened', 'deal_won', 'deal_lost')),
	CONSTRAINT "lead_log_summary_check" CHECK ("lead_log"."summary" is null or char_length("lead_log"."summary") <= 300),
	CONSTRAINT "lead_log_ref_pair_check" CHECK (("lead_log"."ref_source" is null) = ("lead_log"."ref_id" is null))
);
--> statement-breakpoint
ALTER TABLE "lead_log" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "lead_merges" (
	"account_id" uuid NOT NULL,
	"merged_lead_id" uuid NOT NULL,
	"lead_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lead_merges_account_id_merged_lead_id_pk" PRIMARY KEY("account_id","merged_lead_id")
);
--> statement-breakpoint
ALTER TABLE "lead_merges" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "lead_questions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"lead_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"property_id" uuid,
	"missing" text NOT NULL,
	"answer" text,
	"answered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lead_questions_missing_check" CHECK (char_length("lead_questions"."missing") between 1 and 500),
	CONSTRAINT "lead_questions_answer_check" CHECK (("lead_questions"."answer" is null) = ("lead_questions"."answered_at" is null))
);
--> statement-breakpoint
ALTER TABLE "lead_questions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "leads" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"name" text,
	"playbook" text,
	"agent_name" text,
	"anchor_property_id" uuid,
	"language" text,
	"timezone" text,
	"scope_tags" text[] DEFAULT '{}' NOT NULL,
	"scope_property_id" uuid,
	"stage" text DEFAULT 'new' NOT NULL,
	"assistant_state" text DEFAULT 'active' NOT NULL,
	"assistant_run_id" uuid,
	"assistant_run_until" timestamp with time zone,
	"reply_until" timestamp with time zone,
	"context" text,
	"qualification" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"ref_source" text,
	"ref_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leads_language_check" CHECK ("leads"."language" is null or "leads"."language" in ('es', 'en')),
	CONSTRAINT "leads_playbook_check" CHECK ("leads"."playbook" is null or "leads"."playbook" ~ '^[a-z0-9_]{1,40}$'),
	CONSTRAINT "leads_stage_check" CHECK ("leads"."stage" in ('new', 'contacted', 'appointment', 'trash', 'discarded')),
	CONSTRAINT "leads_assistant_state_check" CHECK ("leads"."assistant_state" in ('active', 'paused', 'handoff', 'opted_out')),
	CONSTRAINT "leads_ref_pair_check" CHECK (("leads"."ref_source" is null) = ("leads"."ref_id" is null))
);
--> statement-breakpoint
ALTER TABLE "leads" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "mcp_servers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"name" text NOT NULL,
	"url" text NOT NULL,
	"key_ciphertext" text,
	"key_last4" text,
	"tools" text[],
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mcp_servers_account_name_key" UNIQUE("account_id","name"),
	CONSTRAINT "mcp_servers_status_check" CHECK ("mcp_servers"."status" in ('active', 'inactive'))
);
--> statement-breakpoint
ALTER TABLE "mcp_servers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "messages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"direction" text NOT NULL,
	"channel" text DEFAULT 'chat' NOT NULL,
	"service" text,
	"body" text NOT NULL,
	"attachments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"logged" boolean DEFAULT false NOT NULL,
	"category" text,
	"template_key" text,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"versions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reaction" jsonb,
	"deleted_at" timestamp with time zone,
	"ref_source" text,
	"ref_id" text,
	"status" text NOT NULL,
	"error" text,
	"sent_by" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "messages_account_ref_key" UNIQUE("account_id","ref_source","ref_id"),
	CONSTRAINT "messages_direction_check" CHECK ("messages"."direction" in ('inbound', 'outbound')),
	CONSTRAINT "messages_channel_check" CHECK ("messages"."channel" in ('chat', 'email', 'voice')),
	CONSTRAINT "messages_status_check" CHECK ("messages"."status" in ('queued', 'sent', 'delivered', 'read', 'failed', 'received')),
	CONSTRAINT "messages_category_check" CHECK ("messages"."category" is null or "messages"."category" in ('first_contact', 'reply', 'follow_up', 'visit_reminder', 'rebook', 'handoff', 'email')),
	CONSTRAINT "messages_ref_pair_check" CHECK (("messages"."ref_source" is null) = ("messages"."ref_id" is null))
);
--> statement-breakpoint
ALTER TABLE "messages" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "model_slots" (
	"account_id" uuid NOT NULL,
	"slot" text NOT NULL,
	"secret_id" uuid NOT NULL,
	"model_id" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "model_slots_account_id_slot_pk" PRIMARY KEY("account_id","slot"),
	CONSTRAINT "model_slots_slot_check" CHECK ("model_slots"."slot" in ('chat', 'images', 'audio', 'transcripts')),
	CONSTRAINT "model_slots_model_id_check" CHECK (length("model_slots"."model_id") between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "model_slots" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "outbox" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid,
	"type" text NOT NULL,
	"subject" text NOT NULL,
	"envelope" jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"locked_at" timestamp with time zone,
	"last_error" text,
	"lane" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	CONSTRAINT "outbox_status_check" CHECK ("outbox"."status" in ('queued', 'processing', 'done', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "outbox_lanes" (
	"account_id" uuid NOT NULL,
	"lane" text NOT NULL,
	"state" text DEFAULT 'closed' NOT NULL,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"opened_at" timestamp with time zone,
	"probe_at" timestamp with time zone,
	"cooldown_seconds" integer DEFAULT 900 NOT NULL,
	"last_error" text,
	"probe_outbox_id" uuid,
	"probe_locked_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "outbox_lanes_account_id_lane_pk" PRIMARY KEY("account_id","lane"),
	CONSTRAINT "outbox_lanes_state_check" CHECK ("outbox_lanes"."state" in ('closed', 'open', 'half_open'))
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"developer_name" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"ref_source" text,
	"ref_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "projects_account_ref_key" UNIQUE("account_id","ref_source","ref_id"),
	CONSTRAINT "projects_ref_pair_check" CHECK (("projects"."ref_source" is null) = ("projects"."ref_id" is null))
);
--> statement-breakpoint
ALTER TABLE "projects" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "properties" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"parent_id" uuid,
	"project_id" uuid,
	"kind" text NOT NULL,
	"use" text,
	"subtype" text,
	"name" text NOT NULL,
	"description" text,
	"media" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"tags" text[] DEFAULT '{}' NOT NULL,
	"active" boolean DEFAULT false NOT NULL,
	"latitude" double precision,
	"longitude" double precision,
	"state" text,
	"city" text,
	"neighborhood" text,
	"address" text,
	"address_is_private" boolean DEFAULT true NOT NULL,
	"delivery_stage" text,
	"delivery_date" date,
	"delivery_date_precision" text,
	"delivery_finish" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"ref_source" text,
	"ref_id" text,
	"detail_observed_at" timestamp with time zone,
	"lifecycle_observed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "properties_account_ref_key" UNIQUE("account_id","ref_source","ref_id"),
	CONSTRAINT "properties_kind_check" CHECK ("properties"."kind" in ('terrain', 'house', 'building', 'unit', 'development')),
	CONSTRAINT "properties_use_check" CHECK ("properties"."use" is null or "properties"."use" in ('residential', 'commercial', 'industrial', 'mixed', 'agricultural', 'tourist')),
	CONSTRAINT "properties_coordinates_check" CHECK (("properties"."latitude" is null) = ("properties"."longitude" is null)),
	CONSTRAINT "properties_delivery_stage_check" CHECK ("properties"."delivery_stage" is null or "properties"."delivery_stage" in ('ready', 'under_construction', 'presale')),
	CONSTRAINT "properties_delivery_date_precision_check" CHECK ("properties"."delivery_date_precision" is null or "properties"."delivery_date_precision" in ('day', 'month', 'quarter', 'year')),
	CONSTRAINT "properties_delivery_date_precision_needs_date_check" CHECK ("properties"."delivery_date_precision" is null or "properties"."delivery_date" is not null),
	CONSTRAINT "properties_delivery_finish_check" CHECK ("properties"."delivery_finish" is null or "properties"."delivery_finish" in ('shell', 'grey_shell', 'white_shell', 'finished')),
	CONSTRAINT "properties_delivery_group_check" CHECK ("properties"."delivery_stage" is not null or ("properties"."delivery_date" is null and "properties"."delivery_date_precision" is null and "properties"."delivery_finish" is null)),
	CONSTRAINT "properties_project_member_check" CHECK ("properties"."project_id" is null or ("properties"."parent_id" is null and "properties"."kind" <> 'unit')),
	CONSTRAINT "properties_media_check" CHECK (jsonb_typeof("properties"."media") = 'array' and jsonb_array_length("properties"."media") <= 50),
	CONSTRAINT "properties_ref_pair_check" CHECK (("properties"."ref_source" is null) = ("properties"."ref_id" is null))
);
--> statement-breakpoint
ALTER TABLE "properties" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "property_changes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"field" text NOT NULL,
	"operation" text,
	"rental_period" text,
	"old_value" jsonb,
	"new_value" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "property_changes_field_check" CHECK ("property_changes"."field" in ('price', 'active', 'delivery')),
	CONSTRAINT "property_changes_operation_check" CHECK ("property_changes"."operation" is null or "property_changes"."operation" in ('sale', 'rental')),
	CONSTRAINT "property_changes_rental_period_check" CHECK ("property_changes"."rental_period" is null or "property_changes"."rental_period" in ('month', 'week', 'night'))
);
--> statement-breakpoint
ALTER TABLE "property_changes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "property_charges" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"currency" text NOT NULL,
	"period" text NOT NULL,
	"operation_type" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "property_charges_property_kind_operation_key" UNIQUE NULLS NOT DISTINCT("property_id","kind","operation_type"),
	CONSTRAINT "property_charges_kind_check" CHECK ("property_charges"."kind" in ('maintenance_fee', 'property_tax', 'deposit', 'agency_fee')),
	CONSTRAINT "property_charges_period_check" CHECK ("property_charges"."period" in ('once', 'month', 'quarter', 'year')),
	CONSTRAINT "property_charges_operation_type_check" CHECK ("property_charges"."operation_type" is null or "property_charges"."operation_type" in ('sale', 'rental')),
	CONSTRAINT "property_charges_amount_check" CHECK ("property_charges"."amount" >= 0),
	CONSTRAINT "property_charges_currency_check" CHECK (length("property_charges"."currency") = 3)
);
--> statement-breakpoint
ALTER TABLE "property_charges" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "property_operations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"type" text NOT NULL,
	"price" numeric(14, 2),
	"price_on_request" boolean DEFAULT false NOT NULL,
	"currency" text NOT NULL,
	"price_basis" text DEFAULT 'total' NOT NULL,
	"rental_period" text,
	"includes" text[] DEFAULT '{}' NOT NULL,
	"financing" text[] DEFAULT '{}' NOT NULL,
	"terms" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "property_operations_property_type_period_key" UNIQUE NULLS NOT DISTINCT("property_id","type","rental_period"),
	CONSTRAINT "property_operations_type_check" CHECK ("property_operations"."type" in ('sale', 'rental')),
	CONSTRAINT "property_operations_price_check" CHECK ("property_operations"."price" >= 0),
	CONSTRAINT "property_operations_price_on_request_check" CHECK ("property_operations"."price_on_request" = ("property_operations"."price" is null)),
	CONSTRAINT "property_operations_currency_check" CHECK (length("property_operations"."currency") = 3),
	CONSTRAINT "property_operations_price_basis_check" CHECK ("property_operations"."price_basis" in ('total', 'per_m2')),
	CONSTRAINT "property_operations_rental_period_check" CHECK ("property_operations"."rental_period" is null or "property_operations"."rental_period" in ('month', 'week', 'night')),
	CONSTRAINT "property_operations_rental_period_type_check" CHECK (("property_operations"."type" = 'rental') = ("property_operations"."rental_period" is not null))
);
--> statement-breakpoint
ALTER TABLE "property_operations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "property_specs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"scope" text NOT NULL,
	"key" text NOT NULL,
	"value_text" text,
	"value_number" numeric(14, 4),
	"value_boolean" boolean,
	"unit" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "property_specs_property_scope_key_key" UNIQUE("property_id","scope","key"),
	CONSTRAINT "property_specs_scope_check" CHECK ("property_specs"."scope" in ('unit', 'group')),
	CONSTRAINT "property_specs_value_check" CHECK (("property_specs"."value_text" is not null)::int + ("property_specs"."value_number" is not null)::int + ("property_specs"."value_boolean" is not null)::int = 1)
);
--> statement-breakpoint
ALTER TABLE "property_specs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "token_usage" (
	"account_id" uuid NOT NULL,
	"day" date NOT NULL,
	"input_tokens" bigint NOT NULL,
	"output_tokens" bigint NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "token_usage_account_id_day_pk" PRIMARY KEY("account_id","day")
);
--> statement-breakpoint
ALTER TABLE "token_usage" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "webhook_subscriptions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"url" text NOT NULL,
	"event_types" text[] NOT NULL,
	"secret_ciphertext" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "webhook_subscriptions_status_check" CHECK ("webhook_subscriptions"."status" in ('active', 'disabled'))
);
--> statement-breakpoint
ALTER TABLE "webhook_subscriptions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "zones" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"name" text NOT NULL,
	"aliases" text[] DEFAULT '{}' NOT NULL,
	"members" jsonb NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"ref_source" text,
	"ref_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "zones_account_ref_key" UNIQUE("account_id","ref_source","ref_id"),
	CONSTRAINT "zones_name_length_check" CHECK (char_length("zones"."name") between 1 and 80),
	CONSTRAINT "zones_aliases_count_check" CHECK (cardinality("zones"."aliases") <= 20),
	CONSTRAINT "zones_members_shape_check" CHECK (jsonb_typeof("zones"."members") = 'array' and jsonb_array_length("zones"."members") between 1 and 100),
	CONSTRAINT "zones_ref_pair_check" CHECK (("zones"."ref_source" is null) = ("zones"."ref_id" is null))
);
--> statement-breakpoint
ALTER TABLE "zones" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "account_secrets" ADD CONSTRAINT "account_secrets_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_vocabulary" ADD CONSTRAINT "account_vocabulary_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activities" ADD CONSTRAINT "activities_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activities" ADD CONSTRAINT "activities_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activities" ADD CONSTRAINT "activities_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activities" ADD CONSTRAINT "activities_calendar_id_calendars_id_fk" FOREIGN KEY ("calendar_id") REFERENCES "public"."calendars"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_availability" ADD CONSTRAINT "agent_availability_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_availability" ADD CONSTRAINT "agent_availability_calendar_id_calendars_id_fk" FOREIGN KEY ("calendar_id") REFERENCES "public"."calendars"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_configs" ADD CONSTRAINT "assistant_configs_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendars" ADD CONSTRAINT "calendars_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_memories" ADD CONSTRAINT "conversation_memories_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_memories" ADD CONSTRAINT "conversation_memories_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_assistant_config_id_assistant_configs_id_fk" FOREIGN KEY ("assistant_config_id") REFERENCES "public"."assistant_configs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "csv_files" ADD CONSTRAINT "csv_files_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "csv_mappings" ADD CONSTRAINT "csv_mappings_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_records" ADD CONSTRAINT "inbound_records_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_records" ADD CONSTRAINT "inbound_records_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_records" ADD CONSTRAINT "inbound_records_csv_file_id_csv_files_id_fk" FOREIGN KEY ("csv_file_id") REFERENCES "public"."csv_files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_records" ADD CONSTRAINT "inbound_records_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_notes" ADD CONSTRAINT "knowledge_notes_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_contacts" ADD CONSTRAINT "lead_contacts_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_contacts" ADD CONSTRAINT "lead_contacts_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_external_refs" ADD CONSTRAINT "lead_external_refs_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_external_refs" ADD CONSTRAINT "lead_external_refs_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_inquiries" ADD CONSTRAINT "lead_inquiries_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_inquiries" ADD CONSTRAINT "lead_inquiries_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_interests" ADD CONSTRAINT "lead_interests_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_interests" ADD CONSTRAINT "lead_interests_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_interests" ADD CONSTRAINT "lead_interests_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_log" ADD CONSTRAINT "lead_log_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_log" ADD CONSTRAINT "lead_log_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_merges" ADD CONSTRAINT "lead_merges_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_merges" ADD CONSTRAINT "lead_merges_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_questions" ADD CONSTRAINT "lead_questions_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_questions" ADD CONSTRAINT "lead_questions_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_questions" ADD CONSTRAINT "lead_questions_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_questions" ADD CONSTRAINT "lead_questions_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_questions" ADD CONSTRAINT "lead_questions_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_anchor_property_id_properties_id_fk" FOREIGN KEY ("anchor_property_id") REFERENCES "public"."properties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_scope_property_id_properties_id_fk" FOREIGN KEY ("scope_property_id") REFERENCES "public"."properties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_servers" ADD CONSTRAINT "mcp_servers_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_slots" ADD CONSTRAINT "model_slots_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_slots" ADD CONSTRAINT "model_slots_secret_id_account_secrets_id_fk" FOREIGN KEY ("secret_id") REFERENCES "public"."account_secrets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbox" ADD CONSTRAINT "outbox_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbox_lanes" ADD CONSTRAINT "outbox_lanes_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_parent_id_properties_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."properties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_changes" ADD CONSTRAINT "property_changes_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_changes" ADD CONSTRAINT "property_changes_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_charges" ADD CONSTRAINT "property_charges_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_charges" ADD CONSTRAINT "property_charges_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_operations" ADD CONSTRAINT "property_operations_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_operations" ADD CONSTRAINT "property_operations_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_specs" ADD CONSTRAINT "property_specs_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_specs" ADD CONSTRAINT "property_specs_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "token_usage" ADD CONSTRAINT "token_usage_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_subscriptions" ADD CONSTRAINT "webhook_subscriptions_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zones" ADD CONSTRAINT "zones_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "activities_account_starts_at_idx" ON "activities" USING btree ("account_id","starts_at","id");--> statement-breakpoint
CREATE INDEX "assistant_configs_account_playbook_active_idx" ON "assistant_configs" USING btree ("account_id","playbook","is_active");--> statement-breakpoint
CREATE INDEX "conversation_memories_account_conversation_idx" ON "conversation_memories" USING btree ("account_id","conversation_id");--> statement-breakpoint
CREATE INDEX "conversations_account_lead_idx" ON "conversations" USING btree ("account_id","lead_id");--> statement-breakpoint
CREATE INDEX "csv_files_account_updated_id_idx" ON "csv_files" USING btree ("account_id","updated_at","id");--> statement-breakpoint
CREATE INDEX "inbound_records_csv_file_id_idx" ON "inbound_records" USING btree ("csv_file_id","id");--> statement-breakpoint
CREATE INDEX "knowledge_notes_account_updated_at_idx" ON "knowledge_notes" USING btree ("account_id","updated_at");--> statement-breakpoint
CREATE INDEX "lead_contacts_value_trgm_idx" ON "lead_contacts" USING gin ("value" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "lead_external_refs_lead_id_idx" ON "lead_external_refs" USING btree ("lead_id");--> statement-breakpoint
CREATE INDEX "lead_inquiries_lead_id_created_at_idx" ON "lead_inquiries" USING btree ("lead_id","created_at");--> statement-breakpoint
CREATE INDEX "lead_interests_account_lead_newest_idx" ON "lead_interests" USING btree ("account_id","lead_id",greatest(coalesce("interested_at", '-infinity'::timestamptz), coalesce("offered_at", '-infinity'::timestamptz)) desc);--> statement-breakpoint
CREATE INDEX "lead_log_account_lead_occurred_idx" ON "lead_log" USING btree ("account_id","lead_id","occurred_at" desc,"id" desc);--> statement-breakpoint
CREATE INDEX "lead_questions_account_lead_created_idx" ON "lead_questions" USING btree ("account_id","lead_id","created_at" desc);--> statement-breakpoint
CREATE INDEX "leads_account_updated_id_idx" ON "leads" USING btree ("account_id","updated_at","id");--> statement-breakpoint
CREATE INDEX "leads_name_trgm_idx" ON "leads" USING gin ("name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "messages_conversation_created_idx" ON "messages" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "messages_body_trgm_idx" ON "messages" USING gin ("body" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "outbox_status_available_at_idx" ON "outbox" USING btree ("status","available_at");--> statement-breakpoint
CREATE INDEX "outbox_lane_idx" ON "outbox" USING btree ("account_id","lane") WHERE "outbox"."lane" is not null;--> statement-breakpoint
CREATE INDEX "projects_account_id_idx" ON "projects" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "properties_account_active_idx" ON "properties" USING btree ("account_id","active");--> statement-breakpoint
CREATE INDEX "properties_tags_gin_idx" ON "properties" USING gin ("tags");--> statement-breakpoint
CREATE INDEX "properties_parent_id_idx" ON "properties" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "properties_project_id_idx" ON "properties" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "property_changes_account_property_created_idx" ON "property_changes" USING btree ("account_id","property_id","created_at" desc);--> statement-breakpoint
CREATE INDEX "webhook_subscriptions_account_id_idx" ON "webhook_subscriptions" USING btree ("account_id") WHERE "webhook_subscriptions"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "zones_account_id_idx" ON "zones" USING btree ("account_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "account_secrets" AS PERMISSIVE FOR ALL TO "temari_app" USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid) WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "account_vocabulary" AS PERMISSIVE FOR ALL TO "temari_app" USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid) WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "activities" AS PERMISSIVE FOR ALL TO "temari_app" USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid) WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "agent_availability" AS PERMISSIVE FOR ALL TO "temari_app" USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid) WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "assistant_configs" AS PERMISSIVE FOR ALL TO "temari_app" USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid) WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "calendars" AS PERMISSIVE FOR ALL TO "temari_app" USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid) WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "conversation_memories" AS PERMISSIVE FOR ALL TO "temari_app" USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid) WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "conversations" AS PERMISSIVE FOR ALL TO "temari_app" USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid) WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "csv_files" AS PERMISSIVE FOR ALL TO "temari_app" USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid) WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "csv_mappings" AS PERMISSIVE FOR ALL TO "temari_app" USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid) WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "idempotency_keys" AS PERMISSIVE FOR ALL TO "temari_app" USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid) WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "inbound_records" AS PERMISSIVE FOR ALL TO "temari_app" USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid) WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "knowledge_notes" AS PERMISSIVE FOR ALL TO "temari_app" USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid) WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "lead_contacts" AS PERMISSIVE FOR ALL TO "temari_app" USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid) WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "lead_external_refs" AS PERMISSIVE FOR ALL TO "temari_app" USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid) WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "lead_inquiries" AS PERMISSIVE FOR ALL TO "temari_app" USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid) WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "lead_interests" AS PERMISSIVE FOR ALL TO "temari_app" USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid) WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "lead_log" AS PERMISSIVE FOR ALL TO "temari_app" USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid) WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "lead_merges" AS PERMISSIVE FOR ALL TO "temari_app" USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid) WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "lead_questions" AS PERMISSIVE FOR ALL TO "temari_app" USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid) WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "leads" AS PERMISSIVE FOR ALL TO "temari_app" USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid) WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "mcp_servers" AS PERMISSIVE FOR ALL TO "temari_app" USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid) WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "messages" AS PERMISSIVE FOR ALL TO "temari_app" USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid) WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "model_slots" AS PERMISSIVE FOR ALL TO "temari_app" USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid) WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "projects" AS PERMISSIVE FOR ALL TO "temari_app" USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid) WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "properties" AS PERMISSIVE FOR ALL TO "temari_app" USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid) WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "property_changes" AS PERMISSIVE FOR ALL TO "temari_app" USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid) WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "property_charges" AS PERMISSIVE FOR ALL TO "temari_app" USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid) WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "property_operations" AS PERMISSIVE FOR ALL TO "temari_app" USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid) WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "property_specs" AS PERMISSIVE FOR ALL TO "temari_app" USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid) WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "token_usage" AS PERMISSIVE FOR ALL TO "temari_app" USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid) WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "webhook_subscriptions" AS PERMISSIVE FOR ALL TO "temari_app" USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid) WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "zones" AS PERMISSIVE FOR ALL TO "temari_app" USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid) WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);