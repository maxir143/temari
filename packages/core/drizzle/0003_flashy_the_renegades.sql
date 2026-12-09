CREATE TABLE "csv_files" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"name" text NOT NULL,
	"category" text NOT NULL,
	"columns_hash" text NOT NULL,
	"row_count" integer NOT NULL,
	"status" text DEFAULT 'pending_mapping' NOT NULL,
	"loaded_count" integer DEFAULT 0 NOT NULL,
	"failed_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "csv_files_category_check" CHECK ("csv_files"."category" in ('lead', 'property')),
	CONSTRAINT "csv_files_status_check" CHECK ("csv_files"."status" in ('pending_mapping', 'loading', 'loaded', 'partial', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "csv_mappings" ADD COLUMN "columns_hash" text;--> statement-breakpoint
ALTER TABLE "csv_mappings" ADD COLUMN "proven" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "inbound_records" ADD COLUMN "csv_file_id" uuid;--> statement-breakpoint
ALTER TABLE "inbound_records" ADD COLUMN "load_state" text;--> statement-breakpoint
ALTER TABLE "inbound_records" ADD COLUMN "load_errors" jsonb;--> statement-breakpoint
ALTER TABLE "csv_files" ADD CONSTRAINT "csv_files_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "csv_files_account_updated_id_idx" ON "csv_files" USING btree ("account_id","updated_at","id");--> statement-breakpoint
ALTER TABLE "inbound_records" ADD CONSTRAINT "inbound_records_csv_file_id_csv_files_id_fk" FOREIGN KEY ("csv_file_id") REFERENCES "public"."csv_files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inbound_records_csv_file_id_idx" ON "inbound_records" USING btree ("csv_file_id","id");--> statement-breakpoint
ALTER TABLE "csv_mappings" ADD CONSTRAINT "csv_mappings_account_target_columns_hash_key" UNIQUE("account_id","target","columns_hash");--> statement-breakpoint
ALTER TABLE "inbound_records" ADD CONSTRAINT "inbound_records_load_state_check" CHECK ("inbound_records"."load_state" in ('pending', 'loaded', 'failed'));--> statement-breakpoint
-- hand-written tail (drizzle never emits RLS): the baseline owns the rest.
ALTER TABLE "csv_files" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "csv_files" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "csv_files" FOR ALL TO "temari_app"
  USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid)
  WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);
