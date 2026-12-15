ALTER TABLE "property_operations" ALTER COLUMN "price" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "property_operations" ADD COLUMN "price_on_request" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "property_operations" ADD CONSTRAINT "property_operations_price_on_request_check" CHECK ("property_operations"."price_on_request" = ("property_operations"."price" is null));