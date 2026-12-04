ALTER TABLE "leads" ADD COLUMN "assistant_run_id" uuid;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "assistant_run_until" timestamp with time zone;