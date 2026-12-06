ALTER TABLE "outbox_lanes" ADD COLUMN "probe_outbox_id" uuid;--> statement-breakpoint
ALTER TABLE "outbox_lanes" ADD COLUMN "probe_locked_at" timestamp with time zone;