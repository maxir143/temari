CREATE TABLE "properties" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"parent_id" uuid,
	"kind" text NOT NULL,
	"subtype" text,
	"name" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"latitude" double precision,
	"longitude" double precision,
	"location_labels" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"last_source_update_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "properties_kind_check" CHECK ("properties"."kind" in ('terrain', 'house', 'building', 'unit')),
	CONSTRAINT "properties_status_check" CHECK ("properties"."status" in ('draft', 'available', 'reserved', 'closed')),
	CONSTRAINT "properties_coordinates_check" CHECK (("properties"."latitude" is null) = ("properties"."longitude" is null))
);
--> statement-breakpoint
CREATE TABLE "property_external_refs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"source" text NOT NULL,
	"external_id" text NOT NULL,
	"observed_at" timestamp with time zone,
	"payload_hash" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "property_external_refs_account_source_external_key" UNIQUE("account_id","source","external_id"),
	CONSTRAINT "property_external_refs_source_check" CHECK ("property_external_refs"."source" in ('manual', 'api', 'csv', 'easybroker'))
);
--> statement-breakpoint
CREATE TABLE "property_operations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"type" text NOT NULL,
	"price" numeric(14, 2) NOT NULL,
	"currency" text NOT NULL,
	"terms" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "property_operations_property_type_key" UNIQUE("property_id","type"),
	CONSTRAINT "property_operations_type_check" CHECK ("property_operations"."type" in ('sale', 'rental')),
	CONSTRAINT "property_operations_price_check" CHECK ("property_operations"."price" >= 0),
	CONSTRAINT "property_operations_currency_check" CHECK (length("property_operations"."currency") = 3)
);
--> statement-breakpoint
CREATE TABLE "property_specs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"scope" text NOT NULL,
	"key" text NOT NULL,
	"value_text" text,
	"value_number" numeric(14, 4),
	"unit" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "property_specs_property_scope_key_key" UNIQUE("property_id","scope","key"),
	CONSTRAINT "property_specs_scope_check" CHECK ("property_specs"."scope" in ('unit', 'group')),
	CONSTRAINT "property_specs_value_check" CHECK (("property_specs"."value_text" is not null)::int + ("property_specs"."value_number" is not null)::int = 1)
);
--> statement-breakpoint
ALTER TABLE "inbound_records" DROP CONSTRAINT "inbound_records_source_check";--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_parent_id_properties_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."properties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_external_refs" ADD CONSTRAINT "property_external_refs_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_external_refs" ADD CONSTRAINT "property_external_refs_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_operations" ADD CONSTRAINT "property_operations_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_operations" ADD CONSTRAINT "property_operations_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_specs" ADD CONSTRAINT "property_specs_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_specs" ADD CONSTRAINT "property_specs_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "properties_account_status_idx" ON "properties" USING btree ("account_id","status");--> statement-breakpoint
CREATE INDEX "properties_parent_id_idx" ON "properties" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "property_external_refs_property_id_idx" ON "property_external_refs" USING btree ("property_id");--> statement-breakpoint
ALTER TABLE "inbound_records" ADD CONSTRAINT "inbound_records_source_check" CHECK ("inbound_records"."source" in ('meta_lead_ads', 'google_ads', 'csv', 'api', 'easybroker'));