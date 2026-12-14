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
ALTER TABLE "property_charges" ADD CONSTRAINT "property_charges_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_charges" ADD CONSTRAINT "property_charges_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE no action ON UPDATE no action;