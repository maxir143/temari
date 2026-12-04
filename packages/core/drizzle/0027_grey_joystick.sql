ALTER TABLE "waitlist_entries" DROP CONSTRAINT "waitlist_entries_status_check";--> statement-breakpoint
ALTER TABLE "waitlist_entries" DROP COLUMN "status";--> statement-breakpoint
ALTER TABLE "waitlist_entries" DROP COLUMN "approved_at";