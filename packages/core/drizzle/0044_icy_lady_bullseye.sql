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
