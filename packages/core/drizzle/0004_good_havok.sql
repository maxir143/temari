CREATE TABLE "setup_state" (
	"account_id" uuid PRIMARY KEY NOT NULL,
	"guide_started_at" timestamp with time zone NOT NULL,
	"exchanged_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN "kind" text DEFAULT 'permanent' NOT NULL;--> statement-breakpoint
ALTER TABLE "setup_state" ADD CONSTRAINT "setup_state_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_kind_check" CHECK ("api_keys"."kind" in ('permanent', 'setup'));--> statement-breakpoint
-- hand-written tail (drizzle never emits RLS): account-scoped like every tenant table.
ALTER TABLE "setup_state" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "setup_state" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "setup_state" FOR ALL TO "temari_app"
  USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid)
  WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);
