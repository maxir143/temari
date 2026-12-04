ALTER TABLE "connections" ADD COLUMN "leased_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "lease_owner" text;