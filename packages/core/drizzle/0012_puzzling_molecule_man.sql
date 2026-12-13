CREATE TABLE "assistant_configs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"goal" text NOT NULL,
	"tone" text,
	"required_fields" text[] NOT NULL,
	"handoff_on" text[] NOT NULL,
	"pace" text NOT NULL,
	"scheduling" text NOT NULL,
	"offers" text NOT NULL,
	"is_active" boolean DEFAULT false NOT NULL,
	"created_by" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assistant_configs_account_version_key" UNIQUE("account_id","version"),
	CONSTRAINT "assistant_configs_goal_check" CHECK ("assistant_configs"."goal" in ('book_visit', 'qualify_only', 'qualify_then_handoff')),
	CONSTRAINT "assistant_configs_tone_check" CHECK ("assistant_configs"."tone" is null or "assistant_configs"."tone" in ('warm', 'neutral', 'formal')),
	CONSTRAINT "assistant_configs_required_fields_check" CHECK ("assistant_configs"."required_fields" <@ array['budget','zone','timing','property_type','operation']::text[]),
	CONSTRAINT "assistant_configs_handoff_on_check" CHECK ("assistant_configs"."handoff_on" <@ array['price_negotiation','financing']::text[]),
	CONSTRAINT "assistant_configs_pace_check" CHECK ("assistant_configs"."pace" in ('compact', 'standard', 'extended')),
	CONSTRAINT "assistant_configs_scheduling_check" CHECK ("assistant_configs"."scheduling" in ('same_day', 'next_day', 'planned')),
	CONSTRAINT "assistant_configs_offers_check" CHECK ("assistant_configs"."offers" in ('one', 'three', 'five', 'full_day')),
	CONSTRAINT "assistant_configs_version_check" CHECK ("assistant_configs"."version" >= 1),
	CONSTRAINT "assistant_configs_required_fields_nonempty_check" CHECK (array_length("assistant_configs"."required_fields", 1) >= 1)
);
--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "assistant_rr_cursor" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "assistant_config_id" uuid;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "context_from" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "assistant_configs" ADD CONSTRAINT "assistant_configs_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assistant_configs_account_active_idx" ON "assistant_configs" USING btree ("account_id","is_active");--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_assistant_config_id_assistant_configs_id_fk" FOREIGN KEY ("assistant_config_id") REFERENCES "public"."assistant_configs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- hand-written tail (drizzle never emits RLS): account-scoped like every tenant table.
ALTER TABLE "assistant_configs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "assistant_configs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "assistant_configs" FOR ALL TO "temari_app"
  USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid)
  WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);