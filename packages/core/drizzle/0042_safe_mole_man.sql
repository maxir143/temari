ALTER TABLE "inbound_records" DROP CONSTRAINT "inbound_records_status_check";--> statement-breakpoint
ALTER TABLE "inbound_records" ADD COLUMN "transformed" jsonb;--> statement-breakpoint
ALTER TABLE "inbound_records" ADD COLUMN "blocked_phase" text;--> statement-breakpoint
ALTER TABLE "inbound_records" ADD CONSTRAINT "inbound_records_blocked_phase_check" CHECK ("inbound_records"."blocked_phase" in ('transform', 'load'));--> statement-breakpoint
ALTER TABLE "inbound_records" ADD CONSTRAINT "inbound_records_status_check" CHECK ("inbound_records"."status" in ('received', 'mapped', 'transformed', 'loaded', 'blocked'));