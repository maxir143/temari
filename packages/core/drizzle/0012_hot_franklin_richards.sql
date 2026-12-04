ALTER TABLE "connections" DROP CONSTRAINT "connections_source_check";--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "cursor" text;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "meta" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_source_check" CHECK ("connections"."source" in ('meta_lead_ads', 'google_ads', 'csv', 'api', 'twilio', 'gmail'));