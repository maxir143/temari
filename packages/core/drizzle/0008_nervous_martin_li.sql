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
CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"developer_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "property_operations" DROP CONSTRAINT "property_operations_property_type_key";--> statement-breakpoint
ALTER TABLE "properties" DROP CONSTRAINT "properties_kind_check";--> statement-breakpoint
ALTER TABLE "property_specs" DROP CONSTRAINT "property_specs_value_check";--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "use" text;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "location_precision" text;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "address_public" text;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "address_private" text;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "reveal_private_address" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "floor" integer;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "tower" text;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "delivery_stage" text;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "delivery_date" date;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "delivery_date_precision" text;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "delivery_finish" text;--> statement-breakpoint
ALTER TABLE "property_operations" ADD COLUMN "price_basis" text DEFAULT 'total' NOT NULL;--> statement-breakpoint
ALTER TABLE "property_operations" ADD COLUMN "rental_period" text;--> statement-breakpoint
ALTER TABLE "property_operations" ADD COLUMN "includes" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "property_operations" ADD COLUMN "financing" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "property_specs" ADD COLUMN "value_boolean" boolean;--> statement-breakpoint
ALTER TABLE "account_vocabulary" ADD CONSTRAINT "account_vocabulary_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "projects_account_id_idx" ON "projects" USING btree ("account_id");--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "properties_project_id_idx" ON "properties" USING btree ("project_id");--> statement-breakpoint
ALTER TABLE "property_operations" ADD CONSTRAINT "property_operations_property_type_period_key" UNIQUE NULLS NOT DISTINCT("property_id","type","rental_period");--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_use_check" CHECK ("properties"."use" is null or "properties"."use" in ('residential', 'commercial', 'industrial', 'mixed', 'agricultural', 'tourist'));--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_location_precision_check" CHECK ("properties"."location_precision" is null or "properties"."location_precision" in ('exact', 'street', 'neighborhood', 'approximate'));--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_location_precision_needs_coords_check" CHECK ("properties"."location_precision" is null or "properties"."latitude" is not null);--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_reveal_address_check" CHECK (not "properties"."reveal_private_address" or "properties"."address_private" is not null);--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_delivery_stage_check" CHECK ("properties"."delivery_stage" is null or "properties"."delivery_stage" in ('ready', 'under_construction', 'presale'));--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_delivery_date_precision_check" CHECK ("properties"."delivery_date_precision" is null or "properties"."delivery_date_precision" in ('day', 'quarter'));--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_delivery_finish_check" CHECK ("properties"."delivery_finish" is null or "properties"."delivery_finish" in ('shell', 'grey_shell', 'white_shell', 'finished'));--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_delivery_group_check" CHECK ("properties"."delivery_stage" is not null or ("properties"."delivery_date" is null and "properties"."delivery_date_precision" is null and "properties"."delivery_finish" is null));--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_project_member_check" CHECK ("properties"."project_id" is null or ("properties"."parent_id" is null and "properties"."kind" <> 'unit'));--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_kind_check" CHECK ("properties"."kind" in ('terrain', 'house', 'building', 'unit', 'development'));--> statement-breakpoint
ALTER TABLE "property_operations" ADD CONSTRAINT "property_operations_price_basis_check" CHECK ("property_operations"."price_basis" in ('total', 'per_m2'));--> statement-breakpoint
ALTER TABLE "property_operations" ADD CONSTRAINT "property_operations_rental_period_check" CHECK ("property_operations"."rental_period" is null or "property_operations"."rental_period" in ('month', 'week', 'night'));--> statement-breakpoint
-- hand-written backfill (drizzle never emits data fixes): rentals created before
-- rental_period existed get the same default property.upsert writes, so the check below holds.
UPDATE "property_operations" SET "rental_period" = 'month' WHERE "type" = 'rental' AND "rental_period" IS NULL;--> statement-breakpoint
ALTER TABLE "property_operations" ADD CONSTRAINT "property_operations_rental_period_type_check" CHECK (("property_operations"."type" = 'rental') = ("property_operations"."rental_period" is not null));--> statement-breakpoint
ALTER TABLE "property_specs" ADD CONSTRAINT "property_specs_value_check" CHECK (("property_specs"."value_text" is not null)::int + ("property_specs"."value_number" is not null)::int + ("property_specs"."value_boolean" is not null)::int = 1);--> statement-breakpoint
-- hand-written tail (drizzle never emits RLS): account-scoped like every tenant table.
ALTER TABLE "account_vocabulary" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "account_vocabulary" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "account_vocabulary" FOR ALL TO "temari_app"
  USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid)
  WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "projects" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "projects" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "projects" FOR ALL TO "temari_app"
  USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid)
  WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);