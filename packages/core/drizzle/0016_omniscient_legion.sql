ALTER TABLE "properties" DROP CONSTRAINT "properties_status_check";--> statement-breakpoint
DROP INDEX "properties_account_status_idx";--> statement-breakpoint
CREATE INDEX "properties_account_active_idx" ON "properties" USING btree ("account_id","active");--> statement-breakpoint
ALTER TABLE "properties" DROP COLUMN "status";