-- precision without a date is meaningless and the new check would reject it:
-- normalize legacy rows first so the constraint never fails on existing data
UPDATE "properties" SET "delivery_date_precision" = NULL
WHERE "delivery_date_precision" IS NOT NULL AND "delivery_date" IS NULL;--> statement-breakpoint
ALTER TABLE "properties" DROP CONSTRAINT "properties_delivery_date_precision_check";--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_delivery_date_precision_needs_date_check" CHECK ("properties"."delivery_date_precision" is null or "properties"."delivery_date" is not null);--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_delivery_date_precision_check" CHECK ("properties"."delivery_date_precision" is null or "properties"."delivery_date_precision" in ('day', 'month', 'quarter', 'year'));