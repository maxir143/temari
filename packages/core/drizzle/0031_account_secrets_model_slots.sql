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
	CONSTRAINT "account_secrets_provider_check" CHECK ("account_secrets"."provider" in ('openai')),
	CONSTRAINT "account_secrets_last4_check" CHECK (length("account_secrets"."last4") = 4),
	CONSTRAINT "account_secrets_version_check" CHECK ("account_secrets"."version" > 0)
);
--> statement-breakpoint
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
ALTER TABLE "assistant_keys" DROP CONSTRAINT "assistant_keys_last4_check";--> statement-breakpoint
ALTER TABLE "assistant_keys" DROP CONSTRAINT "assistant_keys_version_check";--> statement-breakpoint
ALTER TABLE "model_calls" ADD COLUMN "slot" text DEFAULT 'chat' NOT NULL;--> statement-breakpoint
ALTER TABLE "model_calls" ADD COLUMN "provider" text DEFAULT 'openai' NOT NULL;--> statement-breakpoint
ALTER TABLE "account_secrets" ADD CONSTRAINT "account_secrets_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_slots" ADD CONSTRAINT "model_slots_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_slots" ADD CONSTRAINT "model_slots_secret_id_account_secrets_id_fk" FOREIGN KEY ("secret_id") REFERENCES "public"."account_secrets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_calls" ADD CONSTRAINT "model_calls_slot_check" CHECK ("model_calls"."slot" in ('chat', 'images', 'audio', 'transcripts'));--> statement-breakpoint
ALTER TABLE "model_calls" ADD CONSTRAINT "model_calls_provider_check" CHECK ("model_calls"."provider" in ('openai'));