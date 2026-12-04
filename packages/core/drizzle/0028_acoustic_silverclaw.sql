ALTER TABLE "waitlist_entries" DROP CONSTRAINT "waitlist_entries_country_check";--> statement-breakpoint
ALTER TABLE "waitlist_entries" DROP COLUMN "name";--> statement-breakpoint
ALTER TABLE "waitlist_entries" DROP COLUMN "company";--> statement-breakpoint
ALTER TABLE "waitlist_entries" DROP COLUMN "country";