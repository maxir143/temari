CREATE TABLE "assistant_keys" (
	"account_id" uuid PRIMARY KEY NOT NULL,
	"key_ciphertext" text NOT NULL,
	"last4" text NOT NULL,
	"version" integer NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"rotated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assistant_keys_last4_check" CHECK (length("assistant_keys"."last4") = 4),
	CONSTRAINT "assistant_keys_version_check" CHECK ("assistant_keys"."version" > 0)
);
--> statement-breakpoint
ALTER TABLE "assistant_keys" ADD CONSTRAINT "assistant_keys_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;