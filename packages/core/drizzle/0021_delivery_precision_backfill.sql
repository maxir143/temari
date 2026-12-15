-- Custom SQL migration file, put your code below! --
UPDATE "properties" SET "delivery_date_precision" = 'day' WHERE "delivery_date" IS NOT NULL AND "delivery_date_precision" IS NULL;--> statement-breakpoint
UPDATE "properties" SET "delivery_date" = date_trunc('quarter', "delivery_date")::date WHERE "delivery_date_precision" = 'quarter';