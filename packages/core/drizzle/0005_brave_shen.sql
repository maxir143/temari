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
	CONSTRAINT "connections_source_check" CHECK ("connections"."source" in ('meta_lead_ads', 'google_ads', 'csv', 'api')),
	CONSTRAINT "connections_status_check" CHECK ("connections"."status" in ('active', 'disabled'))
);
--> statement-breakpoint
CREATE TABLE "inbound_records" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"source" text NOT NULL,
	"dedup_key" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'received' NOT NULL,
	"reason" text,
	"lead_id" uuid,
	"attempts" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbound_records_connection_dedup_key_key" UNIQUE("connection_id","dedup_key"),
	CONSTRAINT "inbound_records_source_check" CHECK ("inbound_records"."source" in ('meta_lead_ads', 'google_ads', 'csv', 'api')),
	CONSTRAINT "inbound_records_status_check" CHECK ("inbound_records"."status" in ('received', 'mapped', 'blocked'))
);
--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_records" ADD CONSTRAINT "inbound_records_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_records" ADD CONSTRAINT "inbound_records_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_records" ADD CONSTRAINT "inbound_records_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE no action ON UPDATE no action;