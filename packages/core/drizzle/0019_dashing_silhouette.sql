ALTER TABLE "properties" DROP CONSTRAINT "properties_location_precision_check";--> statement-breakpoint
ALTER TABLE "properties" DROP CONSTRAINT "properties_location_precision_needs_coords_check";--> statement-breakpoint
ALTER TABLE "properties" DROP CONSTRAINT "properties_reveal_address_check";--> statement-breakpoint
ALTER TABLE "properties" DROP COLUMN "location_precision";--> statement-breakpoint
ALTER TABLE "properties" DROP COLUMN "address_public";--> statement-breakpoint
ALTER TABLE "properties" DROP COLUMN "address_private";--> statement-breakpoint
ALTER TABLE "properties" DROP COLUMN "reveal_private_address";--> statement-breakpoint
ALTER TABLE "properties" DROP COLUMN "floor";--> statement-breakpoint
ALTER TABLE "properties" DROP COLUMN "tower";